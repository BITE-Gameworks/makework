// The AI Node's sound maker (docs/ai.md, Audio models): audio.cpp, the audio models downloaded for it, and one request
// at a time. Only the model asked for is loaded, on the card with the most room.
import { cpus } from "node:os";
import { rm, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { audioModel, audioModels, audioRepo, audioRevision, type AudioModelEntry } from "./audioModels";
import { audioBackend, audioCards, audioNeed, AudioRun, installAudio, placeAudio, serverConfig, writeServerConfig, type AudioRequest, type AudioState } from "./audiocpp";
import type { ModelServer } from "./cardMemory";
import type { AiNodeConfig } from "./config";
import { cardsFor, fitOf, reachedBy, type Fit, type Hardware } from "./hardware";
import { download, fileUrl, sha256Of } from "./huggingface";
import { findFile, freePort } from "./llama";
import type { MadeFile } from "./mediaJobs";
import { launchProcess, runToEnd } from "./runtime";
import { AiNodeVoices } from "./voices";
import type { JobProgress } from "./sdcpp";
import type { Progress } from "./service";

type Job = Progress & { stop: AbortController };

export interface AudioModelView { id: string; name: string; about: string; kind: AudioModelEntry["spec"]["kind"]; size: number; memory: number; license: string; page: string; fit: Fit; installed: boolean }
export interface AudioStatus {
  audiocpp: { build: string; backend: string } | null;
  install: Progress | null;
  state: AudioState | "stopped";
  error: string | null;
  // The model loaded now.
  running: string | null;
  // Every model offered, those here marked.
  models: AudioModelView[];
}

export interface AudioParts {
  dir: string;
  // The audio models folder.
  models: string;
  settings(): AiNodeConfig;
  change(edit: (config: AiNodeConfig) => void): Promise<void>;
  // This computer's cards with what is free on them now.
  hardware(): Promise<Hardware>;
  // Lets go of memory other models hold and don't use now.
  makeRoom(): Promise<void>;
  // Shows a download with the AI Node's others, and takes it away.
  track(id: string, job: Job): void;
  untrack(id: string): void;
  tracked(id: string): boolean;
}

export class AiNodeAudio {
  used = 0;
  private run: AudioRun | null = null;
  private error: string | null = null;
  private installing: Job | null = null;
  private waiting = 0;
  private last: Promise<unknown> = Promise.resolve();
  // The one before is gone once this resolves, and its memory free.
  private stopping: Promise<unknown> = Promise.resolve();

  readonly voices: AiNodeVoices;

  constructor(private readonly parts: AudioParts) {
    this.voices = new AiNodeVoices({ dir: join(parts.models, "voices"), settings: parts.settings, change: parts.change });
  }

  get busy(): boolean {
    return this.waiting > 0;
  }

  get loaded(): boolean {
    return !!this.run;
  }

  status(hardware: Hardware): AudioStatus {
    const { audiocpp } = this.parts.settings();
    const here = new Set(this.parts.settings().audio);
    // A model runs on one card or on the processor.
    const own = { ...hardware, backend: audiocpp?.backend ?? audioBackend(hardware) };
    const largest = Math.max(0, ...cardsFor(own, own.backend).map((g) => g.memory));
    const planned = { ...own, aiMemory: Math.min(largest, hardware.aiMemory ?? largest) };
    const job = this.installing;
    return {
      audiocpp: audiocpp ? { build: audiocpp.build, backend: audiocpp.backend } : null,
      install: job && { text: job.text, done: job.done, total: job.total, error: job.error },
      state: this.run?.state ?? "stopped",
      error: this.run?.error ?? this.error,
      running: this.run?.entry.id ?? null,
      models: audioModels.map((m) => ({
        id: m.id, name: m.name, about: m.about, kind: m.spec.kind, size: m.size, memory: audioNeed(m), license: m.license, page: m.page,
        fit: fitOf(planned, m.size, m.work), installed: here.has(m.id),
      })),
    };
  }

  // What it takes on the cards, for systems that don't tell.
  server(): ModelServer | null {
    const { run } = this;
    return run && { label: run.entry.id, pid: run.pid, estimate: run.card?.gpu.id ? { [run.card.gpu.id]: audioNeed(run.entry) } : {}, note: {} };
  }

  installed(): AudioModelEntry[] {
    if (!this.parts.settings().audiocpp) return [];
    return this.parts.settings().audio.flatMap((id) => audioModel(id) ?? []);
  }

  // The program is kept by its whole path, which changes when the data folder moves to another drive.
  async open(): Promise<void> {
    const installed = this.parts.settings().audiocpp;
    if (!installed || await stat(installed.server).catch(() => null)) return;
    const found = await findFile(join(this.parts.dir, "audio.cpp", `${installed.build}-${installed.backend}`), basename(installed.server)).catch(() => null);
    if (found) installed.server = found;
  }

  startInstall(): void {
    if (this.installing && !this.installing.error) return;
    const job: Job = { text: "Looking for the newest audio.cpp", done: 0, total: null, error: null, stop: new AbortController() };
    this.installing = job;
    void (async () => {
      const old = this.parts.settings().audiocpp;
      // Windows can't replace a program that runs, and the newest build may be the one here.
      await this.stop();
      const audiocpp = await installAudio(this.parts.dir, await this.parts.hardware(), (text, done, total) => Object.assign(job, { text, done, total }), job.stop.signal);
      await this.parts.change((c) => {
        c.audiocpp = audiocpp;
      });
      if (old && `${old.build}-${old.backend}` !== `${audiocpp.build}-${audiocpp.backend}`)
        await rm(join(this.parts.dir, "audio.cpp", `${old.build}-${old.backend}`), { recursive: true, force: true });
      if (this.installing === job) this.installing = null;
    })().catch((e: Error) => {
      job.error = job.stop.signal.aborted ? "Stopped." : e.message;
    });
  }

  async remove(): Promise<void> {
    const { audiocpp } = this.parts.settings();
    if (!audiocpp) return;
    await this.stop();
    await this.parts.change((c) => {
      delete c.audiocpp;
    });
    await rm(join(this.parts.dir, "audio.cpp", `${audiocpp.build}-${audiocpp.backend}`), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }

  private path(entry: AudioModelEntry): string {
    return join(this.parts.models, entry.file);
  }

  startDownload(id: string): void {
    const entry = audioModel(id);
    if (!entry) throw new Error(`There is no audio model ${id}.`);
    if (this.parts.settings().audio.includes(id)) throw new Error(`${entry.name} is here already.`);
    if (this.parts.tracked(id)) return;
    const job: Job = { text: entry.name, done: 0, total: entry.size, error: null, stop: new AbortController() };
    this.parts.track(id, job);
    void (async () => {
      const target = this.path(entry);
      await download(fileUrl(audioRepo, entry.file, audioRevision), target, (done, total) => Object.assign(job, { done, total: total ?? entry.size }), job.stop.signal,
        this.parts.settings().hfToken);
      job.text = `Checking ${entry.name}`;
      if (await sha256Of(target) !== entry.sha256) {
        await rm(target, { force: true });
        throw new Error(`${entry.name} is damaged. Try again.`);
      }
      // Dropped while it was checked.
      if (job.stop.signal.aborted) return;
      await this.parts.change((c) => {
        c.audio = [...c.audio.filter((have) => have !== id), id];
      });
      this.parts.untrack(id);
    })().catch((e: Error) => {
      job.error = job.stop.signal.aborted ? "Stopped." : e.message;
    });
  }

  async removeModel(id: string): Promise<void> {
    const entry = audioModel(id);
    if (!entry || !this.parts.settings().audio.includes(id)) throw new Error(`There is no audio model ${id} here.`);
    if (this.run?.entry.id === id) await this.stop();
    await this.parts.change((c) => {
      c.audio = c.audio.filter((have) => have !== id);
    });
    await rm(this.path(entry), { force: true, maxRetries: 5, retryDelay: 200 });
  }

  // Runs a request when those before it are done. A stopped one ends at once, wherever it is.
  async make(id: string, request: AudioRequest, signal: AbortSignal, onProgress: (progress: JobProgress) => void): Promise<MadeFile[]> {
    const entry = this.installed().find((m) => m.id === id);
    if (!entry) throw new Error(`There is no audio model ${id} on this AI Node.`);
    const kind = entry.spec.savedVoice;
    const voice = kind && this.voices.files(request.savedVoice, kind);
    onProgress({ stage: "queued", share: null });
    this.waiting++;
    const turn = this.last.then(async () => {
      if (signal.aborted) throw new Error("Stopped.");
      onProgress({ stage: "loading", share: null });
      const run = await this.ensure(entry);
      if (signal.aborted) throw new Error("Stopped.");
      onProgress({ stage: "making", share: null, card: run.card?.gpu.name });
      const began = Date.now();
      try {
        return await run.make(request, signal, voice);
      } finally {
        const { build, backend } = this.parts.settings().audiocpp ?? {};
        console.log(`Sound with ${id} on ${run.card ? `${run.card.gpu.name} (${backend})` : "the processor"}, audio.cpp ${build}: ${signal.aborted ? "stopped" : "ended"} after ${Math.round((Date.now() - began) / 1000)} s.`);
        // Some models only notice a hang-up when they are done, and would keep the next request waiting.
        if (signal.aborted && this.run === run) await this.stop();
      }
    }).finally(() => {
      this.waiting--;
      this.used = Date.now();
    });
    this.last = turn.catch(() => {});
    return new Promise((resolve, reject) => {
      const stopped = () => reject(new Error("Stopped."));
      if (signal.aborted) stopped();
      signal.addEventListener("abort", stopped, { once: true });
      void turn.then(resolve, reject).finally(() => signal.removeEventListener("abort", stopped));
    });
  }

  private async ensure(entry: AudioModelEntry): Promise<AudioRun> {
    if (this.run?.entry.id === entry.id && this.run.state === "ready") return this.run;
    await this.stop();
    const { audiocpp } = this.parts.settings();
    if (!audiocpp) throw new Error("Install audio.cpp first.");
    const listed = await runToEnd(audiocpp.server, ["--list-devices", "--json"]);
    const place = async () => placeAudio(audioCards(listed, audiocpp.backend, reachedBy(await this.parts.hardware(), audiocpp.backend)), audioNeed(entry));
    let card = await place();
    if (!card) {
      await this.parts.makeRoom();
      card = await place();
    }
    const port = await freePort();
    const threads = Math.max(1, Math.floor(cpus().length / 2));
    const config = await writeServerConfig(this.parts.dir, serverConfig(entry, this.path(entry), port, audiocpp.backend, card, threads));
    const run = new AudioRun(launchProcess(audiocpp.server, ["--config", config, "--no-ui"], port, { cwd: dirname(audiocpp.server) }), entry, card);
    this.run = run;
    this.error = null;
    try {
      await run.waitReady();
    } catch (e) {
      if (this.run === run) this.run = null;
      this.error = (e as Error).message;
      throw e;
    }
    return run;
  }

  async stop(): Promise<void> {
    const { run } = this;
    this.run = null;
    if (run) this.stopping = Promise.all([this.stopping, run.stop()]);
    await this.stopping;
  }

  async close(): Promise<void> {
    this.installing?.stop.abort();
    await this.stop();
  }
}
