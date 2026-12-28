// Answers others' AI requests from a list of sources (docs/ai.md): on a node its own (node/ai.ts), in the app the AI
// Nodes a member shares with a workspace (sharing.ts). Each member's tokens per day are counted against the
// workspace's limit.
import { claudeBusy, claudeComplete, claudeModels } from "./anthropic";
import { imageGenerate, imageModels, imageUpscale, type ImageModelInfo, type ImageServer, type OnImageProgress } from "../imageGen";
import { llmBusy, llmChat, llmComplete, llmContextSize, llmEmbed, llmModels, llmSeesPictures, UnusableAnswer, type LlmServer } from "../llm";
import { noWebOffers, serverPage, serverRead, serverSearch, webOffers, type WebOffers } from "../searchServer";
import { trimEnd } from "../text";
import type { AiModelsReply, AiRunReply, AiRunRequest } from "../../p2p/nodeAi";
import type { PageAsk } from "../pageStream";

export interface ServedSource { name: string; kind: "openai" | "anthropic"; url: string; key?: string }

const sourcesTtlMs = 10_000;
const modelsTtlMs = 60_000;
const charsPerToken = 4;
// Images count against the same daily limit as text.
export const tokensPerImage = 1000;
// A window of an AI Node's browser closes by itself before this.
const windowKeptMs = 15 * 60_000;

export const today = (now = Date.now()) => new Date(now).toISOString().slice(0, 10);

export class AiServer {
  private sources: { at: number; list: Promise<ServedSource[]> } | null = null;
  private readonly lists = new Map<string, { at: number; models: Promise<string[]> }>();
  private readonly imageLists = new Map<string, { at: number; models: Promise<ImageModelInfo[]> }>();
  private readonly offering = new Map<string, { at: number; offers: Promise<WebOffers> }>();
  // Which source opened a web page's window, and who asked for it: nobody else may use it.
  private readonly windows = new Map<string, { source: ServedSource; asker: string; usedAt: number }>();
  // Image requests running or waiting at each source.
  private readonly imagesAt = new Map<string, number>();
  private readonly usage = new Map<string, number>();
  private readonly infos = new Map<string, Promise<{ vision: boolean; context: number | null }>>();

  // `counted`: called after tokens were added to `usage`.
  constructor(private readonly readSources: () => Promise<ServedSource[]>, private readonly counted: () => void = () => {}) {}

  // Today's use, for keeping it over a restart.
  usageToday(): Record<string, number> {
    const day = today();
    return Object.fromEntries([...this.usage].filter(([key]) => key.endsWith(`|${day}`)));
  }

  addUsage(stored: Record<string, number>): void {
    const day = today();
    for (const [key, used] of Object.entries(stored)) if (key.endsWith(`|${day}`)) this.usage.set(key, (this.usage.get(key) ?? 0) + used);
  }

  async offers(): Promise<boolean> {
    return (await this.listSources()).length > 0;
  }

  private listSources(): Promise<ServedSource[]> {
    if (!this.sources || Date.now() - this.sources.at > sourcesTtlMs) this.sources = { at: Date.now(), list: this.readSources().catch(() => []) };
    return this.sources.list;
  }

  private modelsOf(source: ServedSource): Promise<string[]> {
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

  private imageModelsOf(source: ServedSource): Promise<ImageModelInfo[]> {
    if (source.kind === "anthropic") return Promise.resolve([]);
    const key = `${source.url}|${source.key ?? ""}`;
    const cached = this.imageLists.get(key);
    if (cached && Date.now() - cached.at < modelsTtlMs) return cached.models;
    const models = imageModels({ baseUrl: source.url, apiKey: source.key });
    models.catch(() => this.imageLists.delete(key));
    this.imageLists.set(key, { at: Date.now(), models });
    return models;
  }

  // The first source that does what is asked of the web, if any.
  private async webSource(does: (offers: WebOffers) => boolean): Promise<ServedSource | null> {
    for (const source of await this.listSources()) {
      if (source.kind === "anthropic") continue;
      const key = `${source.url}|${source.key ?? ""}`;
      let known = this.offering.get(key);
      if (!known || Date.now() - known.at > modelsTtlMs) {
        known = { at: Date.now(), offers: webOffers(at(source)).catch(() => noWebOffers) };
        this.offering.set(key, known);
      }
      if (does(await known.offers)) return source;
    }
    return null;
  }

  private searchSource = () => this.webSource((offers) => offers.search);
  // `own`: for the owner of the AI Node, on another of their devices.
  private pageSource = (own: boolean) => this.webSource((offers) => offers.pages && (own || offers.sharedPages));

  private busy(source: ServedSource): number {
    return source.kind === "anthropic" ? claudeBusy() : llmBusy(server(source));
  }

  // Whether a model takes pictures and its context size, asked once per model.
  private info(source: ServedSource, model: string) {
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

  // `own`: asked by the account whose sources these are.
  async models(own = false): Promise<AiModelsReply> {
    const [search, pages] = [this.searchSource(), this.pageSource(own)];
    const offered = new Map<string, { busy: number; source: ServedSource; tools: boolean }>();
    for (const source of await this.listSources()) {
      for (const id of await this.modelsOf(source).catch((): string[] => [])) {
        const busy = this.busy(source);
        const known = offered.get(id);
        const tools = known?.tools || takesTools(source);
        offered.set(id, known && busy >= known.busy ? { ...known, tools } : { busy, source, tools });
      }
    }
    const images = new Map<string, ImageModelInfo & { busy: number }>();
    for (const source of await this.listSources()) {
      const busy = this.imagesAt.get(source.url) ?? 0;
      for (const m of await this.imageModelsOf(source).catch((): ImageModelInfo[] => []))
        if (m.kind !== "segmenter" && (!images.has(m.id) || busy < images.get(m.id)!.busy)) images.set(m.id, { ...m, busy });
    }
    return {
      models: await Promise.all([...offered].map(async ([id, { busy, source, tools }]) => ({ id, busy, tools, ...await this.info(source, id) }))),
      ...(images.size ? { images: [...images.values()] } : {}),
      ...(await search ? { search: true } : {}),
      ...(await pages ? { pages: true } : {}),
    };
  }

  used(workspaceId: string, user: number): number {
    return this.usage.get(`${workspaceId}|${user}|${today()}`) ?? 0;
  }

  private count(workspaceId: string, user: number, tokens: number): void {
    const key = `${workspaceId}|${user}|${today()}`;
    this.usage.set(key, (this.usage.get(key) ?? 0) + tokens);
    this.counted();
  }

  // `dailyTokens`: the workspace's limit per member (0: none). A stopped request counts no tokens: its source didn't say
  // how many it used.
  async run(workspaceId: string, user: number, dailyTokens: number, request: AiRunRequest,
    { own = false, asker, signal, onProgress }: { own?: boolean; asker?: string; signal?: AbortSignal; onProgress?: OnImageProgress } = {}): Promise<AiRunReply> {
    // No model works on it, so it costs no tokens.
    if (request.kind === "page") return this.page(`${workspaceId}|${user}`, own, request.ask, signal);
    if (dailyTokens > 0 && this.used(workspaceId, user) >= dailyTokens)
      return { ok: false, error: `You have used today's ${dailyTokens} tokens of this workspace's node AI.` };
    if (request.kind === "image") {
      const r = request.request;
      return this.atImageSource(workspaceId, user, [r.model, ...(r.loras ?? []).map((l) => l.model)], (s) => imageGenerate({ ...s, asker }, r, signal, onProgress), signal);
    }
    if (request.kind === "upscale") {
      const r = request.request;
      return this.atImageSource(workspaceId, user, [r.model], async (s) => [await imageUpscale({ ...s, asker }, r, signal, onProgress)], signal);
    }
    if (request.kind === "search" || request.kind === "read") return this.lookUp(workspaceId, user, request, signal);
    const candidates: ServedSource[] = [];
    for (const source of await this.listSources())
      if ((request.kind !== "tools" || takesTools(source)) && (await this.modelsOf(source).catch((): string[] => [])).includes(request.model)) candidates.push(source);
    if (!candidates.length) return { ok: false, error: `This node doesn't offer ${request.model}${request.kind === "tools" ? " to other programs" : ""}.` };
    const source = candidates.reduce((a, b) => (this.busy(b) < this.busy(a) ? b : a));
    // Names stay with AI Nodes, the only sources with image models of their own.
    const isAiNode = (await this.imageModelsOf(source).catch((): ImageModelInfo[] => [])).length > 0;
    const to: LlmServer = { ...server(source, request.model), ...(isAiNode ? { asker } : {}) };
    try {
      if (request.kind === "embed") {
        if (source.kind === "anthropic") return { ok: false, error: "Claude has no embedding models." };
        const vectors = await llmEmbed(to, request.texts, signal);
        this.count(workspaceId, user, Math.ceil(request.texts.join("").length / charsPerToken));
        return { ok: true, vectors };
      }
      if (request.kind === "tools") {
        const completion = await llmChat(to, request.chat, signal);
        this.count(workspaceId, user, completion.usage.total_tokens);
        return { ok: true, completion };
      }
      const options = { schema: request.schema, maxTokens: request.maxTokens, temperature: request.temperature, think: request.think, signal };
      const reply = source.kind === "anthropic"
        ? await claudeComplete(source.key ?? null, request.model, request.messages, options)
        : await llmComplete(to, request.messages, options);
      this.count(workspaceId, user, reply.promptTokens + reply.completionTokens);
      return { ok: true, reply };
    } catch (e) {
      if (e instanceof UnusableAnswer) this.count(workspaceId, user, e.reply.promptTokens + e.reply.completionTokens);
      return failure(source, e, signal);
    }
  }

  // Searches the web or reads a page; what comes back counts as the tokens a model reads it in.
  private async lookUp(workspaceId: string, user: number, request: AiRunRequest & { kind: "search" | "read" }, signal?: AbortSignal): Promise<AiRunReply> {
    const source = await this.searchSource();
    if (!source) return { ok: false, error: "This node doesn't search the web." };
    try {
      const answer = request.kind === "search" ? { found: await serverSearch(at(source), request.query, signal) } : { page: await serverRead(at(source), request.url, signal) };
      this.count(workspaceId, user, Math.ceil(JSON.stringify(answer).length / charsPerToken));
      return { ok: true, ...answer };
    } catch (e) {
      return failure(source, e, signal);
    }
  }

  // Opens a web page's window, or does something in one `asker` opened.
  private async page(asker: string, own: boolean, ask: PageAsk, signal?: AbortSignal): Promise<AiRunReply> {
    for (const [id, { usedAt }] of this.windows) if (Date.now() - usedAt > windowKeptMs) this.windows.delete(id);
    const opened = ask.do === "open" ? null : this.windows.get(ask.id);
    if (ask.do !== "open" && opened?.asker !== asker) return { ok: true, shown: { closed: true } };
    const source = opened?.source ?? await this.pageSource(own);
    if (!source) return { ok: false, error: "This node doesn't open web pages." };
    try {
      const shown = await serverPage(at(source), ask, !own, signal);
      const id = ask.do === "open" ? shown.id : ask.id;
      if (shown.closed || ask.do === "close") this.windows.delete(id!);
      else if (id) this.windows.set(id, { source, asker, usedAt: Date.now() });
      return { ok: true, shown };
    } catch (e) {
      return failure(source, e, signal);
    }
  }

  // Runs `call` at the source offering every model in `wanted` with the fewest images waiting; each picture counts as
  // tokensPerImage.
  private async atImageSource(workspaceId: string, user: number, wanted: string[], call: (server: ImageServer) => Promise<string[]>,
    signal?: AbortSignal): Promise<AiRunReply> {
    const candidates: ServedSource[] = [];
    for (const source of await this.listSources()) {
      const ids = new Set((await this.imageModelsOf(source).catch((): ImageModelInfo[] => [])).map((m) => m.id));
      if (wanted.every((id) => ids.has(id))) candidates.push(source);
    }
    if (!candidates.length) return { ok: false, error: `This node doesn't offer ${wanted[0]}.` };
    const waiting = (s: ServedSource) => this.imagesAt.get(s.url) ?? 0;
    const source = candidates.reduce((a, b) => (waiting(b) < waiting(a) ? b : a));
    this.imagesAt.set(source.url, waiting(source) + 1);
    try {
      const images = await call({ baseUrl: source.url, apiKey: source.key });
      this.count(workspaceId, user, images.length * tokensPerImage);
      return { ok: true, images };
    } catch (e) {
      return failure(source, e, signal);
    } finally {
      this.imagesAt.set(source.url, waiting(source) - 1);
    }
  }
}

// Claude takes tools in a form of its own.
const takesTools = (source: ServedSource) => source.kind === "openai";

// What to tell the asker: the source's address stays here.
function failure(source: ServedSource, e: unknown, signal?: AbortSignal): AiRunReply & { ok: false } {
  if (signal?.aborted) return { ok: false, error: "Stopped." };
  const message = e instanceof Error ? e.message : String(e);
  return { ok: false, error: source.url ? message.split(trimEnd(source.url, "/")).join(source.name) : message };
}

const at = (source: ServedSource) => ({ baseUrl: source.url, apiKey: source.key });
const server = (source: ServedSource, model?: string): LlmServer => ({ baseUrl: source.url, apiKey: source.key, model });
