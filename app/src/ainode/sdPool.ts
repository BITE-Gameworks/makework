// The sd-servers that make images and videos (docs/ai.md, Several graphics cards). The main one places each model where
// it fits best, over several cards when one is too small. While it is busy, a model that fits whole on another card
// gets a server of its own there, so jobs on several cards run side by side.
import type { Gpu } from "./hardware";
import { imageCards, imageUse, placeImage, widenedNeed, type CardChoice, type ImageCard, type ImageNeed } from "./imagePlacement";
import type { ModelServer } from "./cardMemory";
import type { JobProgress, SdRun, SdState } from "./sdcpp";

interface Worker {
  // The id of the card it is kept to; null for the main one.
  card: string | null;
  run: SdRun | null;
  // What runs on which card is set when it starts, so it starts again for a model that needs that otherwise, unless
  // other jobs are using it.
  starting: Promise<SdRun> | null;
  // The cards as they were before it took memory, and what it runs on them.
  cards: ImageCard[];
  backend: string | null;
  // Jobs picked for it, and those of them sent and not finished.
  jobs: number;
  sent: number;
  // Whether it runs FP8 weights as 16-bit ones, which it then does to every model it loads: a GGUF would take several
  // times its memory.
  wide: boolean;
  // A card was turned on or off since it started.
  stale: boolean;
  // The model it was last asked for, which it keeps loaded.
  model: string | null;
  need: ImageNeed | null;
  used: number;
}

// Reads the cards sd-server lists and says what it runs on them, before it starts.
export type Place = (listed: string, gpus: Gpu[]) => { backend: string | null; wide: boolean };
export interface SdPoolParts {
  // How the owner wants several cards used.
  choice: () => CardChoice;
  // The cards its build reaches, read now.
  gpus: () => Promise<Gpu[]>;
  // Whether the computer's memory has room for another server with a model of so many bytes.
  hasRam: (bytes: number) => boolean;
  start: (name: string, place: Place) => Promise<SdRun>;
}
export interface SdJob {
  // What its model takes, and the model's id; null for upscalers, which need little.
  need: ImageNeed | null;
  model: string | null;
  // How many pictures it makes, 1 unless given.
  pictures?: number;
  signal: AbortSignal;
  onProgress?: (progress: JobProgress) => void;
}

const gib = 1024 ** 3;
const upscaleBytes = 2 * gib;
const waitMs = 250;
const cardsKeptMs = 2000;
// A card whose server didn't start isn't tried again this soon.
const refusedMs = 10 * 60_000;
const wait = () => new Promise((done) => setTimeout(done, waitMs));
const bytesOf = (need: ImageNeed | null) => (need ? need.text + need.picture + need.work : upscaleBytes);
const newWorker = (card: string | null): Worker => ({
  card, run: null, starting: null, cards: [], backend: null, jobs: 0, sent: 0, wide: false, stale: false, model: null, need: null, used: 0,
});
const usable = (cards: ImageCard[]) => cards.filter((c) => !c.gpu.off).toSorted((a, b) => b.free - a.free);

export class SdPool {
  private readonly main = newWorker(null);
  private others: Worker[] = [];
  private gpusRead: { at: number; gpus: Promise<Gpu[]> } | null = null;
  private readonly refused = new Map<string, number>();
  // Stopped servers are gone once this resolves, and their memory free.
  private stopping: Promise<unknown> = Promise.resolve();

  constructor(private readonly parts: SdPoolParts) {}

  private get workers(): Worker[] {
    return [this.main, ...this.others];
  }

  get running(): boolean {
    return this.workers.some((w) => w.run);
  }

  get busy(): boolean {
    return this.workers.some((w) => w.jobs);
  }

  get state(): SdState | "stopped" {
    const states = this.workers.flatMap((w) => w.run?.state ?? []);
    return states.find((s) => s === "ready") ?? states[0] ?? "stopped";
  }

  get error(): string | null {
    return this.main.run?.error ?? null;
  }

  // What each server should take on each card, for systems that don't tell.
  servers(): ModelServer[] {
    return this.workers.flatMap((w) => (w.run ? [{
      label: w.model ?? "Image models", pid: w.run.pid, ...(w.need ? imageUse(w.cards, w.backend, w.need) : { estimate: {}, note: {} }),
    }] : []));
  }

  // The cards changed: servers start again for that at their next job.
  cardsChanged(): void {
    this.gpusRead = null;
    this.refused.clear();
    for (const w of this.workers) w.stale = true;
    void this.stopOthers();
  }

  stopUnused(ms: number, now = Date.now()): void {
    for (const w of this.workers) if (w.run?.state === "ready" && !w.jobs && now - w.used > ms) void this.stopWorker(w);
  }

  // Stops those nobody waits for.
  async stopIdle(): Promise<void> {
    await Promise.all(this.workers.filter((w) => !w.jobs).map((w) => this.stopWorker(w)));
  }

  async stop(): Promise<void> {
    await Promise.all(this.workers.map((w) => this.stopWorker(w)));
  }

  private async stopWorker(w: Worker): Promise<void> {
    const { run } = w;
    w.run = null;
    if (w.card) this.others = this.others.filter((other) => other !== w);
    if (!run) return;
    const gone = run.stop();
    this.stopping = Promise.all([this.stopping, gone]);
    await gone;
  }

  private async stopOthers(): Promise<void> {
    await Promise.all(this.others.filter((w) => !w.jobs).map((w) => this.stopWorker(w)));
  }

  private gpus(): Promise<Gpu[]> {
    if (!this.gpusRead || Date.now() - this.gpusRead.at > cardsKeptMs) this.gpusRead = { at: Date.now(), gpus: this.parts.gpus() };
    return this.gpusRead.gpus;
  }

  private place(w: Worker, need: ImageNeed | null): { backend: string | null; wide: boolean } {
    const wide = widenedNeed(w.cards, need);
    return { backend: w.card ? usable(w.cards)[0]?.name ?? null : placeImage(w.cards, wide ?? need, this.parts.choice()), wide: !!wide };
  }

  // The ids of the cards a server works on.
  private cardsOf(w: Worker): string[] {
    const names = w.backend?.split(/[,&]/).map((part) => part.split("=").pop());
    const on = usable(w.cards);
    return (names ? on.filter((c) => names.includes(c.name)) : on.slice(0, 1)).flatMap((c) => c.gpu.id ?? []);
  }

  // Takes a server for a job; null while it should wait for one. Nothing is awaited between choosing and taking.
  private async pick(job: SdJob): Promise<Worker | null> {
    const { main } = this;
    const take = (w: Worker) => {
      w.jobs++;
      return w;
    };
    if (this.parts.choice().mode !== "jobs") return take(main);
    const roomy = (job.pictures ?? 1) > 1 ? await this.largestFor(job) : null;
    if (roomy) return take(roomy);
    const loaded = this.workers.find((w) => job.model && w.model === job.model && w.run?.state === "ready" && !w.jobs && !w.stale);
    if (loaded) return take(loaded);
    if (!main.jobs) return take(main);
    const gpus = (await this.gpus()).filter((g) => !g.off && g.id);
    if (!main.jobs || gpus.length < 2) return take(main);
    // Which cards it works on is known once it started.
    if (main.run?.state !== "ready") return null;
    const taken = this.cardsOf(main);
    const able = gpus.flatMap((gpu) => (taken.includes(gpu.id!) ? [] : this.roomOn(gpu, job) ?? []));
    if (!able.length) return take(main);
    const next = able.filter((c) => !c.worker?.jobs).toSorted((a, b) => b.free - a.free)[0];
    if (!next) return null;
    if (next.worker) return take(next.worker);
    const worker = newWorker(next.id);
    this.others.push(worker);
    return take(worker);
  }

  // The server a card has or could get for a job, when its model fits there whole.
  private roomOn(gpu: Gpu, job: SdJob): { id: string; worker: Worker | undefined; free: number } | null {
    if (Date.now() - (this.refused.get(gpu.id!) ?? -Infinity) < refusedMs) return null;
    const bytes = bytesOf(job.need);
    const worker = this.others.find((w) => w.card === gpu.id);
    const free = Math.min(gpu.memory || Infinity, (gpu.free ?? gpu.memory) + (worker?.need ? bytesOf(worker.need) : 0));
    return free >= bytes && (worker || this.parts.hasRam(bytes)) ? { id: gpu.id!, worker, free } : null;
  }

  // Several pictures at once go to the card with the most memory, usually the fastest, when the owner has another one
  // used first. Null when the main server works there anyway, or it has no room now.
  private async largestFor(job: SdJob): Promise<Worker | null> {
    const { first } = this.parts.choice();
    const gpus = (await this.gpus()).filter((g) => !g.off && g.id).toSorted((a, b) => b.memory - a.memory);
    const [largest] = gpus;
    if (!largest || !gpus.some((g) => g.id === first) || largest.id === first || (this.main.run && this.cardsOf(this.main).includes(largest.id!))) return null;
    const room = this.roomOn(largest, job);
    if (!room || room.worker?.jobs) return null;
    if (room.worker) return room.worker;
    const worker = newWorker(largest.id!);
    this.others.push(worker);
    return worker;
  }

  private async launch(w: Worker, need: ImageNeed | null): Promise<SdRun> {
    await Promise.all([this.stopping, w.run?.stop()]);
    Object.assign(w, { stale: false, model: null, need: null, cards: [], backend: null });
    // A model too large for one card needs the others free.
    if (!w.card && bytesOf(need) > Math.max(0, ...(await this.gpus()).map((g) => g.memory))) await this.stopOthers();
    return this.parts.start(w.card ? `images-${w.card.toLowerCase().replace(/[^a-z0-9]+/g, "-")}` : "images", (listed, gpus) => {
      const cards = imageCards(listed, gpus);
      w.cards = w.card ? cards.filter((c) => c.gpu.id === w.card) : cards;
      if (w.card && !w.cards.length) throw new Error("stable-diffusion.cpp doesn't see that card.");
      return Object.assign(w, this.place(w, need));
    });
  }

  private async ensure(w: Worker, need: ImageNeed | null): Promise<SdRun> {
    while (w.run && w.wide && need && !this.place(w, need).wide) {
      if (w.sent) await wait();
      else await w.run.stop().finally(() => (w.run = null));
    }
    const { backend, wide } = this.place(w, need);
    if (w.run && w.jobs === 1 && !w.starting && (w.stale || (need && (wide !== w.wide || backend !== w.backend)))) {
      const { run } = w;
      w.run = null;
      await run.stop();
    }
    if (!w.run || w.run.state === "failed") {
      w.starting ??= this.launch(w, need).finally(() => (w.starting = null));
      w.run = await w.starting;
    }
    const { run } = w;
    while (run.state === "loading") await wait();
    if (run.state === "failed") throw new Error(run.error ?? "sd-server failed to start.");
    return run;
  }

  // Runs a job on the server that can start it first. `cards`: the ids of those it works on.
  async use<T>(job: SdJob, work: (run: SdRun, on: { backend: string | null; cards: string[] }) => Promise<T>): Promise<T> {
    for (;;) {
      job.signal.throwIfAborted();
      const w = await this.pick(job);
      if (!w) {
        job.onProgress?.({ stage: "queued", share: null });
        await wait();
        continue;
      }
      try {
        let run: SdRun;
        try {
          run = await this.ensure(w, job.need);
        } catch (e) {
          if (!w.card) throw e;
          console.warn("An image server for another card didn't start:", e);
          this.refused.set(w.card, Date.now());
          await this.stopWorker(w);
          continue;
        }
        if (job.need) Object.assign(w, { model: job.model, need: (w.wide ? widenedNeed(w.cards, job.need) : null) ?? job.need });
        w.sent++;
        try {
          return await work(run, { backend: w.backend, cards: this.cardsOf(w) });
        } finally {
          w.sent--;
        }
      } finally {
        w.jobs--;
        w.used = Date.now();
        if (w.card && w.stale && !w.jobs) void this.stopWorker(w);
      }
    }
  }
}
