// What the AI Node does (docs/ai.md, AI Node): its models from Hugging Face, downloads, llama.cpp and the servers it
// runs. server.ts puts this on the network.
import { unwatchFile, watchFile } from "node:fs";
import { rm } from "node:fs/promises";
import { join, relative } from "node:path";
import { readAiConfig, writeAiConfig, type AiNodeConfig, type InstalledModel } from "./config";
import type { GgufInfo } from "./gguf";
import { cacheBytes, detectHardware, fitOf, type Fit, type Hardware, memoryNeed } from "./hardware";
import { samplingFor } from "./families";
import { download, fileUrl, modelChoices, remoteGgufInfo, repoChoices, samplingDefaults, searchModels, type HfChoice, type HfModel } from "./huggingface";
import { foundLlama, freePort, installLlama, LlamaRun, type RunState } from "./llama";

// Models hold their memory only while tasks come: one unused this long stops, and the next request starts it again.
const defaultIdleMinutes = 15;

export interface Progress { text: string; done: number; total: number | null; error: string | null }

export interface ChoiceView {
  quant: string;
  size: number;
  fit: Fit;
  // The context the fit is for: the model's own up to 32k, less when that doesn't fit on the graphics card.
  context: number;
  installed: boolean;
}

// The quantization of a model to take here, for lists of many models: sized from the files alone, so its fit is an
// estimate (opening the model reads its description for the exact one).
export interface BestChoice { quant: string; size: number; fit: Fit }
export interface ModelSummary extends HfModel { best: BestChoice | null; embeddings: boolean }

export interface ModelView extends InstalledModel {
  state: RunState | "stopped";
  error: string | null;
  fit: Fit | null;
}

export interface Status {
  name: string;
  version: string;
  hardware: Hardware;
  llama: { build: string | null; backend: string | null; server: string } | null;
  install: Progress | null;
  downloads: (Progress & { id: string })[];
  models: ModelView[];
  hasHfToken: boolean;
  graphicsBudget: number | null;
  idleMinutes: number | null;
}

const contexts = [32768, 16384, 8192, 4096];

// The largest usual context up to the model's own that keeps it on the graphics card, else the smallest.
// Agents send their instructions and tools with every request, several thousand tokens before the chat: below this
// a model is of little use to them, so a smaller card puts fewer layers on it rather than taking less context.
export const leastContext = 16384;

export function defaultContext(hardware: Hardware, size: number, info: GgufInfo | null): number {
  const trained = info?.trainedContext ?? 8192;
  const least = Math.min(leastContext, trained);
  if (!info) return least;
  const options = contexts.filter((c) => c <= trained && c >= least);
  const fit = (c: number) => fitOf(hardware, size, cacheBytes(hardware, info, c));
  return options.find((c) => fit(c) === "gpu") ?? (fit(least) !== "too-large" ? least : contexts.find((c) => c < least && fit(c) !== "too-large") ?? 4096);
}

// The cache at an 8k context is about this share of a model's file (less for models with few KV heads).
const cacheShare = 0.15;
const summaryTtlMs = 6 * 60 * 60_000;
// Where recommendations come from: llama.cpp's own conversions first, then the makers and the best-known converter.
const publishers = ["ggml-org", "Qwen", "google", "mistralai", "unsloth"];
const recommendedCount = 10;
const partlyCount = 3;

// The best quantization that fits on the graphics card (up to Q8_0: full precision is rarely worth its size), else
// a 4-bit one that runs partly on the CPU.
export function bestChoice(hardware: Hardware, choices: HfChoice[]): BestChoice | null {
  // 1- and 2-bit quantizations lose too much to recommend.
  const quantized = choices.filter((c) => !/^(FP?16|BF16|FP?32)$/.test(c.quant) && !/^I?Q[12]([_-]|$)/.test(c.quant));
  if (!quantized.length) return null;
  const fit = (c: HfChoice) => fitOf(hardware, c.size, c.size * cacheShare);
  const onCard = quantized.filter((c) => fit(c) === "gpu").at(-1);
  const pick = onCard ?? quantized.find((c) => /^I?Q4/.test(c.quant)) ?? quantized[0];
  return { quant: pick.quant, size: pick.size, fit: fit(pick) };
}

// Runs `work` on every item, a few at a time.
async function inBatches<T, R>(items: T[], work: (item: T) => Promise<R>, atOnce = 6): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(atOnce, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await work(items[i]);
    }
  }));
  return results;
}

// "ggml-org/Qwen4-35B-A3B-GGUF" and "unsloth/Qwen4-35B-A3B-GGUF" are one model.
const familyOf = (repo: string) => repo.split("/").pop()!.toLowerCase().replace(/[-_.]gguf$/, "").replace(/-qat-q4_0$/, "");

const isEmbedding = (repo: string, pipeline: string | null) =>
  pipeline === "feature-extraction" || pipeline === "sentence-similarity" || /embed/i.test(repo);

// "unsloth/Qwen3-8B-GGUF", "Q4_K_M" -> "qwen3-8b-q4_k_m"
export function modelId(repo: string, quant: string, taken: string[]): string {
  const base = `${repo.split("/").pop()!.replace(/[-_.]?gguf$/i, "")}-${quant}`.toLowerCase().replace(/[^a-z0-9._-]+/g, "-");
  let id = base;
  for (let n = 2; taken.includes(id); n++) id = `${base}-${n}`;
  return id;
}

export class AiNodeService {
  private config!: AiNodeConfig;
  private hardware!: Hardware;
  private readonly runs = new Map<string, LlamaRun>();
  private readonly downloads = new Map<string, Progress & { stop: AbortController }>();
  private install: (Progress & { stop: AbortController }) | null = null;
  private found: string | null = null;
  private readonly infos = new Map<string, Promise<GgufInfo | null>>();
  private readonly pipelines = new Map<string, string | null>();
  private saving = Promise.resolve();
  private readonly fileLists = new Map<string, { at: number; choices: Promise<HfChoice[]> }>();
  private recommendations: { at: number; list: Promise<ModelSummary[]> } | null = null;
  private readonly lastUsed = new Map<string, number>();
  private idleTimer: ReturnType<typeof setInterval> | null = null;

  constructor(readonly dir: string, readonly version: string) {}

  async open(): Promise<void> {
    this.config = await readAiConfig(this.dir);
    await writeAiConfig(this.dir, this.config);
    // `forget` and `code --new` change the file while the AI Node runs.
    watchFile(join(this.dir, "ai-node.json"), { interval: 2000 }, () => {
      void readAiConfig(this.dir).then((stored) => {
        this.config.devices = stored.devices;
        this.config.pairCode = stored.pairCode;
      }, () => {});
    });
    this.hardware = await detectHardware(this.dir);
    this.found = await foundLlama();
    for (const model of this.config.models.filter((m) => m.autostart)) await this.start(model.id).catch(() => {});
    this.idleTimer = setInterval(() => this.stopIdle(), 30_000);
  }

  // The hardware to plan models against: with graphics memory set aside, that less what running models take.
  private planned(): Hardware {
    const budget = this.config.graphicsBudget;
    if (!budget) return this.hardware;
    const running = [...this.runs.values()].reduce((sum, r) =>
      sum + memoryNeed(r.settings.size, r.settings.info ? cacheBytes(this.hardware, r.settings.info, r.settings.context) : 0), 0);
    return { ...this.hardware, aiMemory: Math.max(0, budget - running) };
  }

  // A request went to `id` now.
  used(id: string): void {
    this.lastUsed.set(id, Date.now());
  }

  private stopIdle(): void {
    const minutes = this.config.idleMinutes ?? defaultIdleMinutes;
    if (!minutes) return;
    for (const [id, run] of this.runs) {
      if (run.state !== "ready") continue;
      if (Date.now() - (this.lastUsed.get(id) ?? 0) > minutes * 60_000) this.stop(id);
    }
  }

  // The running server for `id`, started first when it's installed but stopped (stopped when idle, say).
  async ensure(id: string): Promise<LlamaRun | null> {
    if (!this.config.models.some((m) => m.id === id)) return null;
    this.used(id);
    if (!this.ready(id)) await this.start(id);
    const run = this.runs.get(id);
    while (run?.state === "loading") await new Promise((done) => setTimeout(done, 300));
    if (run?.state === "failed") throw new Error(run.error ?? `${id} failed to start.`);
    return this.ready(id);
  }

  setMemory(change: { graphicsBudget?: number | null; idleMinutes?: number | null }): Promise<void> {
    // Recommendations were picked for the old amount.
    this.recommendations = null;
    return this.change((c) => {
      if (change.graphicsBudget !== undefined) {
        if (change.graphicsBudget && change.graphicsBudget > 0) c.graphicsBudget = Math.round(change.graphicsBudget);
        else delete c.graphicsBudget;
      }
      if (change.idleMinutes !== undefined) {
        c.idleMinutes = change.idleMinutes && change.idleMinutes > 0 ? Math.round(change.idleMinutes) : 0;
      }
    });
  }

  stopAll(): void {
    for (const id of [...this.runs.keys()]) this.stop(id);
  }

  settings(): AiNodeConfig {
    return this.config;
  }

  // Paired devices and the code come from the file first: the command line changes them while the AI Node runs.
  // One at a time, so two changes don't write over each other.
  change(edit: (config: AiNodeConfig) => void): Promise<void> {
    const next = this.saving.then(async () => {
      const stored = await readAiConfig(this.dir);
      this.config.devices = stored.devices;
      this.config.pairCode = stored.pairCode;
      edit(this.config);
      await writeAiConfig(this.dir, this.config);
    });
    this.saving = next.catch(() => {});
    return next;
  }

  close(): void {
    unwatchFile(join(this.dir, "ai-node.json"));
    if (this.idleTimer) clearInterval(this.idleTimer);
    for (const run of this.runs.values()) run.stop();
    for (const d of this.downloads.values()) d.stop.abort();
    this.install?.stop.abort();
  }

  private llamaServer(): string | null {
    return this.config.llama?.server ?? this.found;
  }

  // Free memory and the programs holding it change all the time; read again while someone looks.
  private hardwareAt = 0;
  private refreshSoon(): void {
    if (Date.now() - this.hardwareAt < 10_000) return;
    this.hardwareAt = Date.now();
    void detectHardware(this.dir).then((hardware) => (this.hardware = hardware), () => {});
  }

  status(): Status {
    this.refreshSoon();
    const llama = this.config.llama ?? (this.found ? { build: null, backend: null, server: this.found } : null);
    return {
      name: this.config.name,
      version: this.version,
      hardware: this.hardware,
      llama,
      install: this.install && { text: this.install.text, done: this.install.done, total: this.install.total, error: this.install.error },
      downloads: [...this.downloads].map(([id, d]) => ({ id, text: d.text, done: d.done, total: d.total, error: d.error })),
      models: this.config.models.map((m) => {
        const run = this.runs.get(m.id);
        return {
          ...m,
          state: run?.state ?? "stopped",
          error: run?.error ?? null,
          // A running model's memory already counts as taken.
          fit: m.info && !run ? fitOf(this.planned(), m.size, cacheBytes(this.hardware, m.info, m.context)) : null,
        };
      }),
      hasHfToken: !!this.config.hfToken,
      graphicsBudget: this.config.graphicsBudget ?? null,
      idleMinutes: this.config.idleMinutes ?? defaultIdleMinutes,
    };
  }

  async refreshHardware(): Promise<Hardware> {
    this.hardware = await detectHardware(this.dir);
    return this.hardware;
  }

  startInstall(): void {
    if (this.install && !this.install.error) return;
    const job = { text: "Looking for the newest llama.cpp", done: 0, total: null as number | null, error: null as string | null, stop: new AbortController() };
    this.install = job;
    void installLlama(this.dir, this.hardware, (text, done, total) => Object.assign(job, { text, done, total }), job.stop.signal)
      .then(async (llama) => {
        await this.change((c) => {
          c.llama = llama;
        });
        if (this.install === job) this.install = null;
      }, (e: Error) => {
        job.error = e.message;
      });
  }

  private filesOf(repo: string): Promise<HfChoice[]> {
    const cached = this.fileLists.get(repo);
    if (cached && Date.now() - cached.at < summaryTtlMs) return cached.choices;
    const choices = repoChoices(repo, this.config.hfToken);
    choices.catch(() => this.fileLists.delete(repo));
    this.fileLists.set(repo, { at: Date.now(), choices });
    return choices;
  }

  private summarize(models: HfModel[]): Promise<ModelSummary[]> {
    for (const m of models) this.pipelines.set(m.id, m.pipeline);
    return inBatches(models, async (m) => ({
      ...m,
      best: bestChoice(this.planned(), await this.filesOf(m.id).catch((): HfChoice[] => [])),
      embeddings: isEmbedding(m.id, m.pipeline),
    }));
  }

  async search(query: string): Promise<ModelSummary[]> {
    return this.summarize(await searchModels(query, this.config.hfToken));
  }

  // Popular models from known publishers that run well here: those that fit on the graphics card first, and an
  // embedding model or two. Asked again every few hours.
  recommended(): Promise<ModelSummary[]> {
    if (this.recommendations && Date.now() - this.recommendations.at < summaryTtlMs) return this.recommendations.list;
    const list = (async () => {
      const lists = await Promise.all(publishers.map((author) => searchModels("", this.config.hfToken, author, 20).catch((): HfModel[] => [])));
      const seen = new Set<string>();
      // Conversions are named "...-GGUF"; that leaves out a publisher's other repos.
      const candidates = lists.flat().filter((m) => {
        if (!/gguf$/i.test(m.id)) return false;
        const family = familyOf(m.id);
        if (seen.has(family)) return false;
        seen.add(family);
        return true;
      }).toSorted((a, b) => b.downloads - a.downloads).slice(0, 40);
      const summaries = (await this.summarize(candidates)).filter((m) => m.best && m.best.fit !== "too-large");
      const chat = summaries.filter((m) => !m.embeddings);
      // Of those that fit on the card the largest, which answer best; then popular ones that run partly on the CPU.
      const onCard = chat.filter((m) => m.best!.fit === "gpu").toSorted((a, b) => b.best!.size - a.best!.size);
      const partly = chat.filter((m) => m.best!.fit === "partly");
      const picked = [...onCard.slice(0, recommendedCount - partlyCount), ...partly.slice(0, partlyCount)];
      return [...picked, ...summaries.filter((m) => m.embeddings).slice(0, 2)];
    })();
    list.catch(() => (this.recommendations = null));
    this.recommendations = { at: Date.now(), list };
    return list;
  }

  // Removes the llama.cpp this AI Node installed (one found on the PATH stays), stopping the models it runs.
  async removeLlama(): Promise<void> {
    const llama = this.config.llama;
    if (!llama) return;
    for (const id of [...this.runs.keys()]) this.stop(id);
    const folder = join(this.dir, "llama.cpp", `${llama.build}-${llama.backend}`);
    await this.change((c) => {
      delete c.llama;
    });
    await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }

  // A model's size and layout are the same in every quantization, so one file's description serves all.
  private remoteInfo(repo: string, file: string): Promise<GgufInfo | null> {
    let known = this.infos.get(repo);
    if (!known) {
      known = remoteGgufInfo(repo, file, this.config.hfToken).catch(() => null);
      this.infos.set(repo, known);
    }
    return known;
  }

  async choices(repo: string): Promise<{ choices: ChoiceView[]; gated: boolean; license: string | null }> {
    const found = await modelChoices(repo, this.config.hfToken);
    const info = found.choices.length ? await this.remoteInfo(repo, found.choices[0].files[0]) : null;
    return {
      gated: found.gated,
      license: found.license,
      choices: found.choices.map((c) => {
        const context = defaultContext(this.planned(), c.size, info);
        return {
          quant: c.quant,
          size: c.size,
          context,
          fit: info ? fitOf(this.planned(), c.size, cacheBytes(this.hardware, info, context)) : fitOf(this.planned(), c.size, 0),
          installed: this.config.models.some((m) => m.repo === repo && m.quant === c.quant),
        };
      }),
    };
  }

  // Downloads a quantization of a model, with its vision projector and sampling defaults, and adds it.
  async startDownload(repo: string, quant: string): Promise<string> {
    const found = await modelChoices(repo, this.config.hfToken);
    const choice = found.choices.find((c) => c.quant === quant);
    if (!choice) throw new Error(`${repo} has no ${quant}.`);
    const id = modelId(repo, quant, [...this.config.models.map((m) => m.id), ...this.downloads.keys()]);
    const job = { text: `${repo} ${quant}`, done: 0, total: choice.size as number | null, error: null as string | null, stop: new AbortController() };
    this.downloads.set(id, job);
    const modelsDir = join(this.dir, "models");
    const paths = [...choice.files, ...(choice.mmproj ? [choice.mmproj] : [])];
    void (async () => {
      let before = 0;
      for (const path of paths) {
        const target = join(modelsDir, repo, path);
        await download(fileUrl(repo, path), target, (done) => {
          job.done = before + done;
        }, job.stop.signal, this.config.hfToken);
        before = job.done;
      }
      const info = await this.remoteInfo(repo, choice.files[0]);
      const sampling = await samplingDefaults([repo, found.baseModel], this.config.hfToken);
      const pipeline = this.pipelines.get(repo) ?? null;
      const model: InstalledModel = {
        id, repo, quant,
        files: choice.files.map((f) => relative(modelsDir, join(modelsDir, repo, f))),
        mmproj: choice.mmproj ? relative(modelsDir, join(modelsDir, repo, choice.mmproj)) : null,
        size: choice.size,
        context: defaultContext(this.planned(), choice.size, info),
        embeddings: isEmbedding(repo, pipeline),
        sampling, info, license: found.license, autostart: false,
      };
      await this.change((c) => {
        c.models.push(model);
      });
      this.downloads.delete(id);
    })().catch((e: Error) => {
      job.error = job.stop.signal.aborted ? "Stopped." : e.message;
    });
    return id;
  }

  // Stops a download, or forgets a failed one; the part downloaded stays to carry on from.
  dropDownload(id: string): void {
    const job = this.downloads.get(id);
    job?.stop.abort();
    this.downloads.delete(id);
  }

  private model(id: string): InstalledModel {
    const model = this.config.models.find((m) => m.id === id);
    if (!model) throw new Error(`There is no model ${id}.`);
    return model;
  }

  async start(id: string): Promise<void> {
    const model = this.model(id);
    const binary = this.llamaServer();
    if (!binary) throw new Error("Install llama.cpp first.");
    const current = this.runs.get(id);
    if (current && current.state !== "failed") return;
    current?.stop();
    // Layers go to the card by what's free now, not when the AI Node started.
    this.hardware = await detectHardware(this.dir);
    const modelsDir = join(this.dir, "models");
    const run = new LlamaRun(binary, {
      id, files: model.files.map((f) => join(modelsDir, f)), mmproj: model.mmproj ? join(modelsDir, model.mmproj) : null,
      context: model.context, embeddings: model.embeddings, sampling: samplingFor([model.sampling, model.info?.sampling], model.repo, model.info?.name), info: model.info, size: model.size,
    }, this.planned(), await freePort(), () => {});
    this.runs.set(id, run);
  }

  stop(id: string): void {
    this.runs.get(id)?.stop();
    this.runs.delete(id);
    this.lastUsed.delete(id);
  }

  async update(id: string, change: { context?: number; autostart?: boolean }): Promise<void> {
    const model = this.model(id);
    await this.change(() => {
      if (change.context !== undefined) model.context = Math.max(512, Math.min(1_048_576, Math.round(change.context)));
      if (change.autostart !== undefined) model.autostart = change.autostart;
    });
  }

  async remove(id: string): Promise<void> {
    const model = this.model(id);
    this.stop(id);
    await this.change((c) => {
      c.models = c.models.filter((m) => m.id !== id);
    });
    // Files another installed model still uses (a shared vision projector) stay.
    const used = new Set(this.config.models.flatMap((m) => [...m.files, ...(m.mmproj ? [m.mmproj] : [])]));
    for (const f of [...model.files, ...(model.mmproj ? [model.mmproj] : [])])
      if (!used.has(f)) await rm(join(this.dir, "models", f), { force: true });
  }

  // The server a request for `model` goes to.
  ready(model: string): LlamaRun | null {
    const run = this.runs.get(model);
    return run?.state === "ready" ? run : null;
  }

  readyRuns(): LlamaRun[] {
    return [...this.runs.values()].filter((r) => r.state === "ready");
  }
}
