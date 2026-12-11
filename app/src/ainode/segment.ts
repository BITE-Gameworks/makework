// Segment Anything on the AI Node (core/segment.ts, docs/ai.md): its files downloaded into <data>/segment the first
// time it's asked for, run by ONNX Runtime's WebAssembly on the processor. Node can't start ONNX Runtime's threads,
// so looking at a picture takes several seconds; the masks after it are quick.
import { randomUUID } from "node:crypto";
import { readFile, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { ortWasm, samFiles, samModels, SamModel, samPixels, samSide, sizeOf, type SamEmbedding, type SamFile, type SamPrompt } from "../core/segment";
import { download, sha256Of } from "./huggingface";

const variant = "int8";
const files = samFiles(variant, ortWasm.cpu);
// Each picture looked at holds about 16 MB.
const keptPictures = 4;

export interface SegmentJob { text: string; done: number; total: number | null; error: string | null; stop: AbortController }

export class AiNodeSegmenter {
  private model: Promise<SamModel> | null = null;
  private fetching: Promise<void> | null = null;
  private readonly pictures = new Map<string, SamEmbedding>();
  used = 0;

  // `track` shows a download with the AI Node's others; `done` takes it away.
  constructor(private readonly dir: string, private readonly track: (job: SegmentJob) => void, private readonly done: () => void) {}

  get loaded(): boolean {
    return this.model !== null;
  }

  private path(f: SamFile) {
    return join(this.dir, f.name);
  }

  private async missing(): Promise<SamFile[]> {
    const have = await Promise.all(files.map((f) => stat(this.path(f)).then((s) => s.size === f.size, () => false)));
    return files.filter((_, i) => !have[i]);
  }

  private fetch(): Promise<void> {
    this.fetching ??= (async () => {
      const wanted = await this.missing();
      if (!wanted.length) return;
      const job: SegmentJob = { text: "Segment Anything", done: 0, total: sizeOf(wanted), error: null, stop: new AbortController() };
      this.track(job);
      try {
        let before = 0;
        for (const f of wanted) {
          const part = `${this.path(f)}.download`;
          await download(f.url, part, (got) => (job.done = before + got), job.stop.signal);
          if (await sha256Of(part) !== f.sha256) {
            await rm(part, { force: true });
            throw new Error(`${f.name} is damaged. Try again.`);
          }
          await rename(part, this.path(f));
          before += f.size;
        }
        this.done();
      } catch (e) {
        job.error = job.stop.signal.aborted ? "Stopped." : (e as Error).message;
        throw e;
      }
    })();
    this.fetching.catch(() => {
      this.fetching = null;
    });
    return this.fetching;
  }

  private load(): Promise<SamModel> {
    this.model ??= (async () => {
      await this.fetch();
      const ort = await import("onnxruntime-web/wasm");
      ort.env.wasm.numThreads = 1;
      ort.env.wasm.wasmBinary = await readFile(this.path(ortWasm.cpu));
      const bytes = async (list: SamFile[]) => Promise.all(list.map(async (f) => new Uint8Array(await readFile(this.path(f)))));
      return SamModel.load(ort, variant, { encoder: await bytes(samModels[variant].encoder), decoder: await bytes(samModels[variant].decoder) });
    })();
    this.model.catch(() => {
      this.model = null;
    });
    return this.model;
  }

  // Looks at a 1024 by 1024 picture (RGB bytes); gives the id to ask about it with.
  async encode(rgb: Uint8Array): Promise<string> {
    if (rgb.length !== samSide * samSide * 3) throw new Error(`Send the picture as ${samSide} by ${samSide} RGB bytes.`);
    const model = await this.load();
    this.used = Date.now();
    const embedding = await model.encode(samPixels(rgb, 3));
    const id = randomUUID();
    this.pictures.set(id, embedding);
    for (const old of this.pictures.keys()) if (this.pictures.size > keptPictures) this.pictures.delete(old);
    return id;
  }

  // The mask for points and a box on a picture looked at before; null when it's no longer kept.
  async decode(id: string, prompt: SamPrompt): Promise<Uint8Array | null> {
    const embedding = this.pictures.get(id);
    if (!embedding) return null;
    this.used = Date.now();
    return (await this.load()).decode(embedding, prompt);
  }

  unload(): void {
    this.model = null;
    this.pictures.clear();
  }

  async remove(): Promise<void> {
    this.unload();
    await rm(this.dir, { recursive: true, force: true });
  }
}
