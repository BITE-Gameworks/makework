// The models this node offers members (docs/ai.md): sources in node.json (`ai add`), with keys that never leave this
// node. Members with "Use nodes' AI" ask it over the mesh (p2p/nodeAi.ts); each one's tokens per day are counted
// against the workspace's limit and kept in <data>/ai-usage.json.
import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { claudeBusy, claudeComplete, claudeModels } from "../core/ai/anthropic";
import { imageGenerate, imageModels, imageUpscale, type ImageModelInfo, type ImageServer, type OnImageProgress } from "../core/imageGen";
import { llmBusy, llmComplete, llmContextSize, llmEmbed, llmModels, llmSeesPictures, type LlmServer } from "../core/llm";
import type { AiModelsReply, AiRunReply, AiRunRequest } from "../p2p/nodeAi";
import { readConfig, type NodeAiSource } from "./config";

const sourcesTtlMs = 10_000;
const modelsTtlMs = 60_000;
const saveEveryMs = 30_000;
const charsPerToken = 4;
// Images count against the same daily limit as text.
export const tokensPerImage = 1000;

export const today = (now = Date.now()) => new Date(now).toISOString().slice(0, 10);

export class NodeAi {
  private sources: { at: number; list: Promise<NodeAiSource[]> } | null = null;
  private readonly lists = new Map<string, { at: number; models: Promise<string[]> }>();
  private readonly imageLists = new Map<string, { at: number; models: Promise<ImageModelInfo[]> }>();
  // Image requests running or waiting at each source.
  private readonly imagesAt = new Map<string, number>();
  private usage = new Map<string, number>();
  private readonly infos = new Map<string, Promise<{ vision: boolean; context: number | null }>>();
  private dirty = false;
  private readonly timer: ReturnType<typeof setInterval>;
  private readonly usageFile: string;

  constructor(dir: string, private readonly readSources = async () => (await readConfig(dir)).ai?.sources ?? []) {
    this.usageFile = join(dir, "ai-usage.json");
    void readFile(this.usageFile, "utf8").then((text) => {
      const day = today();
      const stored = JSON.parse(text) as Record<string, number>;
      for (const [key, used] of Object.entries(stored)) if (key.endsWith(`|${day}`)) this.usage.set(key, (this.usage.get(key) ?? 0) + used);
    }, () => {});
    this.timer = setInterval(() => void this.save(), saveEveryMs);
    this.timer.unref?.();
  }

  close(): Promise<void> {
    clearInterval(this.timer);
    return this.save();
  }

  private async save(): Promise<void> {
    if (!this.dirty) return;
    this.dirty = false;
    const day = today();
    const kept = Object.fromEntries([...this.usage].filter(([key]) => key.endsWith(`|${day}`)));
    await writeFile(`${this.usageFile}.tmp`, JSON.stringify(kept), { mode: 0o600 });
    await rename(`${this.usageFile}.tmp`, this.usageFile);
  }

  private listSources(): Promise<NodeAiSource[]> {
    if (!this.sources || Date.now() - this.sources.at > sourcesTtlMs) this.sources = { at: Date.now(), list: this.readSources().catch(() => []) };
    return this.sources.list;
  }

  private modelsOf(source: NodeAiSource): Promise<string[]> {
    const key = `${source.kind}|${source.url}|${source.key ?? ""}`;
    const cached = this.lists.get(key);
    if (cached && Date.now() - cached.at < modelsTtlMs) return cached.models;
    const models = source.kind === "anthropic"
      ? claudeModels(source.key ?? null).then((list) => list.map((m) => m.id))
      : llmModels(server(source));
    models.catch(() => this.lists.delete(key));
    this.lists.set(key, { at: Date.now(), models });
    return models;
  }

  private imageModelsOf(source: NodeAiSource): Promise<ImageModelInfo[]> {
    if (source.kind === "anthropic") return Promise.resolve([]);
    const key = `${source.url}|${source.key ?? ""}`;
    const cached = this.imageLists.get(key);
    if (cached && Date.now() - cached.at < modelsTtlMs) return cached.models;
    const models = imageModels({ baseUrl: source.url, apiKey: source.key });
    models.catch(() => this.imageLists.delete(key));
    this.imageLists.set(key, { at: Date.now(), models });
    return models;
  }

  private busy(source: NodeAiSource): number {
    return source.kind === "anthropic" ? claudeBusy() : llmBusy(server(source));
  }

  // Whether a model takes pictures and its context size, asked once per model.
  private info(source: NodeAiSource, model: string) {
    const key = `${source.kind}|${source.url}|${model}`;
    let known = this.infos.get(key);
    if (!known) {
      known = source.kind === "anthropic"
        ? claudeModels(source.key ?? null).then((list) => {
          const found = list.find((m) => m.id === model);
          return { vision: found?.seesPictures ?? true, context: found?.contextSize ?? null };
        })
        : Promise.all([llmSeesPictures(server(source, model)), llmContextSize(server(source, model))]).then(([vision, context]) => ({ vision, context }));
      known.catch(() => this.infos.delete(key));
      this.infos.set(key, known);
    }
    return known.catch(() => ({ vision: false, context: null }));
  }

  async models(): Promise<AiModelsReply> {
    const offered = new Map<string, { busy: number; source: NodeAiSource }>();
    for (const source of await this.listSources()) {
      for (const id of await this.modelsOf(source).catch((): string[] => [])) {
        const busy = this.busy(source);
        if (!offered.has(id) || busy < offered.get(id)!.busy) offered.set(id, { busy, source });
      }
    }
    const images = new Map<string, ImageModelInfo & { busy: number }>();
    for (const source of await this.listSources()) {
      const busy = this.imagesAt.get(source.url) ?? 0;
      for (const m of await this.imageModelsOf(source).catch((): ImageModelInfo[] => []))
        if (m.kind !== "segmenter" && (!images.has(m.id) || busy < images.get(m.id)!.busy)) images.set(m.id, { ...m, busy });
    }
    return {
      models: await Promise.all([...offered].map(async ([id, { busy, source }]) => ({ id, busy, ...await this.info(source, id) }))),
      ...(images.size ? { images: [...images.values()] } : {}),
    };
  }

  used(workspaceId: string, user: number): number {
    return this.usage.get(`${workspaceId}|${user}|${today()}`) ?? 0;
  }

  private count(workspaceId: string, user: number, tokens: number): void {
    const key = `${workspaceId}|${user}|${today()}`;
    this.usage.set(key, (this.usage.get(key) ?? 0) + tokens);
    this.dirty = true;
  }

  // `dailyTokens`: the workspace's limit per member (0: none). A stopped request counts no tokens: its source didn't say
  // how many it used.
  async run(workspaceId: string, user: number, dailyTokens: number, request: AiRunRequest, signal?: AbortSignal, onProgress?: OnImageProgress): Promise<AiRunReply> {
    if (dailyTokens > 0 && this.used(workspaceId, user) >= dailyTokens)
      return { ok: false, error: `You have used today's ${dailyTokens} tokens of this workspace's node AI.` };
    if (request.kind === "image") {
      const r = request.request;
      return this.atImageSource(workspaceId, user, [r.model, ...(r.loras ?? []).map((l) => l.model)], (s) => imageGenerate(s, r, signal, onProgress), signal);
    }
    if (request.kind === "upscale") {
      const r = request.request;
      return this.atImageSource(workspaceId, user, [r.model], async (s) => [await imageUpscale(s, r, signal, onProgress)], signal);
    }
    const candidates: NodeAiSource[] = [];
    for (const source of await this.listSources())
      if ((await this.modelsOf(source).catch((): string[] => [])).includes(request.model)) candidates.push(source);
    if (!candidates.length) return { ok: false, error: `This node doesn't offer ${request.model}.` };
    const source = candidates.reduce((a, b) => (this.busy(b) < this.busy(a) ? b : a));
    try {
      if (request.kind === "embed") {
        if (source.kind === "anthropic") return { ok: false, error: "Claude has no embedding models." };
        const vectors = await llmEmbed(server(source, request.model), request.texts, signal);
        this.count(workspaceId, user, Math.ceil(request.texts.join("").length / charsPerToken));
        return { ok: true, vectors };
      }
      const options = { schema: request.schema, maxTokens: request.maxTokens, temperature: request.temperature, signal };
      const reply = source.kind === "anthropic"
        ? await claudeComplete(source.key ?? null, request.model, request.messages, options)
        : await llmComplete(server(source, request.model), request.messages, options);
      this.count(workspaceId, user, reply.promptTokens + reply.completionTokens);
      return { ok: true, reply };
    } catch (e) {
      if (signal?.aborted) return { ok: false, error: "Stopped." };
      // The source's address stays on this node.
      const message = e instanceof Error ? e.message : String(e);
      return { ok: false, error: source.url ? message.split(source.url.replace(/\/+$/, "")).join(source.name) : message };
    }
  }

  // Runs `call` at the source offering every model in `wanted` with the fewest images waiting; each picture counts as
  // tokensPerImage.
  private async atImageSource(workspaceId: string, user: number, wanted: string[], call: (server: ImageServer) => Promise<string[]>,
    signal?: AbortSignal): Promise<AiRunReply> {
    const candidates: NodeAiSource[] = [];
    for (const source of await this.listSources()) {
      const ids = new Set((await this.imageModelsOf(source).catch((): ImageModelInfo[] => [])).map((m) => m.id));
      if (wanted.every((id) => ids.has(id))) candidates.push(source);
    }
    if (!candidates.length) return { ok: false, error: `This node doesn't offer ${wanted[0]}.` };
    const waiting = (s: NodeAiSource) => this.imagesAt.get(s.url) ?? 0;
    const source = candidates.reduce((a, b) => (waiting(b) < waiting(a) ? b : a));
    this.imagesAt.set(source.url, waiting(source) + 1);
    try {
      const images = await call({ baseUrl: source.url, apiKey: source.key });
      this.count(workspaceId, user, images.length * tokensPerImage);
      return { ok: true, images };
    } catch (e) {
      if (signal?.aborted) return { ok: false, error: "Stopped." };
      const message = e instanceof Error ? e.message : String(e);
      return { ok: false, error: message.split(source.url.replace(/\/+$/, "")).join(source.name) };
    } finally {
      this.imagesAt.set(source.url, waiting(source) - 1);
    }
  }
}

const server = (source: NodeAiSource, model?: string): LlmServer => ({ baseUrl: source.url, apiKey: source.key, model });
