// See-through on the AI Node (docs/ai.md, Layers): takes a drawn character apart into layers, with what each hides painted
// in. Installed when the owner asks, with a Python of its own, into <data>/see-through and <data>/models/layers. Each
// picture is a run of its own, so the card is free again after it.
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { PictureLayers } from "../core/imageGen";
import type { ModelServer } from "./cardMemory";
import { cudaVersion, type Gpu, type Hardware } from "./hardware";
import { download, fileUrl, sha256Of } from "./huggingface";
import { findFile, unpackFlat } from "./llama";
import { layersModels, packages, pythonVersion, seeThroughCode, seeThroughCommit, torchIndex, torchPackages, uvBuilds, uvRelease } from "./layersFiles";
import { layersScript, listFile, progressMark } from "./layersScript";
import { launchProcess } from "./runtime";
import type { JobProgress } from "./sdcpp";
import type { Progress } from "./service";

export const layersId = "see-through";
const gib = 1024 ** 3;
// Its graphics memory whole, and with the parts not in use kept in the computer's memory.
const wholeBytes = 15 * gib;
const leastBytes = 10 * gib;
// The least CUDA of the driver its PyTorch runs with.
const leastCuda = 12;
const programBytes = 7 * gib;
const waitMs = 500;
const modelBytes = layersModels.flatMap((m) => m.files).reduce((sum, f) => sum + f.size, 0);

export interface LayersStatus {
  installed: boolean;
  // Why this computer can't run it, null when it can.
  problem: string | null;
  // What the installation downloads.
  size: number;
  install: Progress | null;
}

export interface LayersParts {
  dir: string;
  models: string;
  hardware(): Promise<Hardware>;
  known(): Hardware;
  // Lets go of memory other models hold and don't use now.
  makeRoom(): Promise<void>;
  // Whether other image work is on.
  busy(): boolean;
  token(): string | undefined;
}

// The cards large enough for it, that the owner lets models use.
const able = (hardware: Hardware) => hardware.gpus.filter((g) => g.vendor === "nvidia" && g.index !== undefined && !g.off && g.memory >= leastBytes);

export function layersProblem(hardware: Hardware): string | null {
  if (!uvBuilds[`${hardware.platform}-${hardware.arch}`]) return "It runs on Linux and Windows with an x64 processor only.";
  if (!able(hardware).length) return "It needs an NVIDIA graphics card with at least 10 GB of memory.";
  return cudaVersion(hardware.cuda) < leastCuda ? "It needs a newer NVIDIA driver." : null;
}

// The card with the most free memory, and whether it has to keep parts of the models off it. Null when none has room.
export function placeLayers(hardware: Hardware): { gpu: Gpu; offload: boolean } | null {
  const free = (g: Gpu) => g.free ?? g.memory;
  const [gpu] = able(hardware).toSorted((a, b) => free(b) - free(a));
  return gpu && free(gpu) >= leastBytes ? { gpu, offload: free(gpu) < wholeBytes } : null;
}

// Reads the progress lines out of what the script prints; `last` is the end of the rest, for errors.
export function readProgress(onProgress: (progress: { stage: string; share: number }) => void) {
  let rest = "";
  let other = "";
  return {
    onText(text: string) {
      const lines = (rest + text).split(/[\r\n]+/);
      rest = lines.pop() ?? "";
      for (const line of lines) {
        if (line.startsWith(progressMark)) onProgress(JSON.parse(line.slice(progressMark.length)) as { stage: string; share: number });
        else if (line.trim()) other = `${other}\n${line}`.slice(-4000);
      }
    },
    last: () => `${other}\n${rest}`.trim().split("\n").at(-1) ?? "",
  };
}

type Job = Progress & { stop: AbortController };

export class AiNodeLayers {
  private here = false;
  private job: Job | null = null;
  private last: Promise<unknown> = Promise.resolve();
  private running: { pid: number | null; gpu: Gpu; stop(): Promise<void> } | null = null;

  constructor(private readonly parts: LayersParts) {}

  private get folder() {
    return join(this.parts.dir, "see-through");
  }
  private get python() {
    return process.platform === "win32" ? join(this.folder, "env", "Scripts", "python.exe") : join(this.folder, "env", "bin", "python");
  }
  // Written last, with the version of what is there.
  private get mark() {
    return join(this.folder, "installed.txt");
  }

  async open(): Promise<void> {
    this.here = await readFile(this.mark, "utf8").then((version) => version.trim() === seeThroughCommit, () => false);
  }

  get installed(): boolean {
    return this.here;
  }

  status(): LayersStatus {
    const { job } = this;
    return {
      installed: this.here, problem: layersProblem(this.parts.known()), size: modelBytes + programBytes / 2,
      install: job && { text: job.text, done: job.done, total: job.total, error: job.error },
    };
  }

  server(): ModelServer | null {
    const { running } = this;
    return running && { label: layersId, pid: running.pid, estimate: running.gpu.id ? { [running.gpu.id]: wholeBytes } : {}, note: {} };
  }

  startInstall(): void {
    if (this.job && !this.job.error) return;
    const job: Job = { text: "Looking at this computer", done: 0, total: null, error: null, stop: new AbortController() };
    this.job = job;
    void this.install(job).then(() => {
      if (this.job === job) this.job = null;
    }, (e: Error) => {
      job.error = job.stop.signal.aborted ? "Stopped." : e.message;
    });
  }

  private async install(job: Job): Promise<void> {
    const { signal } = job.stop;
    const hardware = await this.parts.hardware();
    const problem = layersProblem(hardware);
    if (problem) throw new Error(problem);
    if (hardware.freeDisk !== null && hardware.freeDisk < modelBytes + 2 * programBytes)
      throw new Error(`It needs ${Math.ceil((modelBytes + 2 * programBytes) / 1e9)} GB free on the disk.`);
    const show = (text: string) => (done: number, total: number | null) => Object.assign(job, { text, done, total });

    await this.downloadModels(job);
    // Half an installation may be left from one that was stopped.
    await rm(this.folder, { recursive: true, force: true });
    await mkdir(this.folder, { recursive: true });
    const uvBuild = uvBuilds[`${hardware.platform}-${hardware.arch}`]!;
    const archive = join(this.folder, uvBuild.name);
    await download(`${uvRelease}${uvBuild.name}`, archive, show("uv, which gets Python"), signal);
    if (await sha256Of(archive) !== uvBuild.sha256) throw new Error(`${uvBuild.name} is damaged. Try again.`);
    await unpackFlat(archive, join(this.folder, "uv"));
    const code = join(this.folder, "see-through.tar.gz");
    await download(seeThroughCode, code, show("See-through"), signal);
    await unpackFlat(code, join(this.folder, "code"));
    await Promise.all([archive, code].map((file) => rm(file, { force: true })));

    const uv = await findFile(join(this.folder, "uv"), process.platform === "win32" ? "uv.exe" : "uv");
    if (!uv) throw new Error("The download of uv has no program in it.");
    // Nothing outside its folder: Python, the packages' cache and settings of the computer's own uv.
    const env = { UV_CACHE_DIR: join(this.folder, "cache"), UV_PYTHON_INSTALL_DIR: join(this.folder, "python"), UV_NO_CONFIG: "1", UV_NO_PROGRESS: "1" };
    const pip = ["pip", "install", "--python", this.python];
    show("Python")(0, null);
    await this.run(uv, ["venv", "--managed-python", "--python", pythonVersion, join(this.folder, "env")], signal, { env });
    show("PyTorch, about 3.5 GB")(0, null);
    await this.run(uv, [...pip, "--index-url", torchIndex, ...torchPackages], signal, { env });
    show("Python packages")(0, null);
    await this.run(uv, [...pip, ...packages], signal, { env });
    await rm(env.UV_CACHE_DIR, { recursive: true, force: true });

    show("Trying it")(0, null);
    await this.run(this.python, ["-c", "import torch; assert torch.cuda.is_available(), 'PyTorch finds no NVIDIA card it can use.'; from utils.inference_utils import further_extr"],
      signal, { cwd: join(this.folder, "code", "common") });
    await writeFile(this.mark, seeThroughCommit);
    this.here = true;
  }

  private async downloadModels(job: Job): Promise<void> {
    const files = layersModels.flatMap((model) => model.files.map((file) => ({ ...file, model, target: join(this.parts.models, model.folder, ...file.path.split("/")) })));
    let before = 0;
    for (const { model, target, path, size, sha256 } of files) {
      const text = "See-through's models";
      Object.assign(job, { text, done: before, total: modelBytes });
      if (await stat(target).then((s) => s.size, () => null) !== size) {
        await download(fileUrl(model.repo, path, model.revision), target, (done) => Object.assign(job, { done: before + done }), job.stop.signal, this.parts.token());
        if (sha256) job.text = "Checking See-through's models";
        if ((await stat(target)).size !== size || (sha256 && await sha256Of(target) !== sha256)) {
          await rm(target, { force: true });
          throw new Error(`${path} is damaged. Try again.`);
        }
      }
      before += size;
    }
  }

  // Runs a program to its end; fails with the last line it printed.
  private async run(program: string, args: string[], signal: AbortSignal, options: { cwd?: string; env?: Record<string, string>; onStart?: (run: { pid: number | null; stop(): Promise<void> }) => void } = {},
    onProgress: (progress: { stage: string; share: number }) => void = () => {}): Promise<void> {
    signal.throwIfAborted();
    const printed = readProgress(onProgress);
    const child = launchProcess(program, args, 0, { cwd: options.cwd, env: options.env });
    options.onStart?.(child);
    child.onOutput(printed.onText);
    const stop = () => void child.stop();
    signal.addEventListener("abort", stop, { once: true });
    try {
      const { code, error } = await new Promise<{ code: number | null; error?: string }>((resolve) => child.onExit((ended, why) => resolve({ code: ended, error: why })));
      signal.throwIfAborted();
      if (code !== 0) throw new Error(error ?? (printed.last() || `It ended with code ${code ?? "unknown"}.`));
    } finally {
      signal.removeEventListener("abort", stop);
    }
  }

  // Takes a picture (PNG, JPEG or WebP bytes) apart, when those before it are done.
  split(picture: Buffer, seed: number, signal: AbortSignal, onProgress: (progress: JobProgress) => void): Promise<PictureLayers> {
    if (!this.here) return Promise.reject(new Error("See-through isn't installed on this AI Node."));
    onProgress({ stage: "queued", share: null });
    const turn = this.last.then(() => this.make(picture, seed, signal, onProgress));
    this.last = turn.catch(() => {});
    return turn;
  }

  private async room(signal: AbortSignal): Promise<{ gpu: Gpu; offload: boolean }> {
    while (this.parts.busy()) {
      signal.throwIfAborted();
      await new Promise((done) => setTimeout(done, waitMs));
    }
    await this.parts.makeRoom();
    const place = placeLayers(await this.parts.hardware());
    if (!place) throw new Error("See-through needs 10 GB free on an NVIDIA graphics card. Close what uses it, or stop other models.");
    return place;
  }

  private async make(picture: Buffer, seed: number, signal: AbortSignal, onProgress: (progress: JobProgress) => void): Promise<PictureLayers> {
    signal.throwIfAborted();
    const { gpu, offload } = await this.room(signal);
    const card = gpu.name;
    onProgress({ stage: "loading", share: 0, card });
    const work = join(this.folder, "work", randomUUID());
    try {
      await mkdir(work, { recursive: true });
      const [script, source, out] = [join(work, "run.py"), join(work, "picture.png"), join(work, "out")];
      await Promise.all([writeFile(script, layersScript), writeFile(source, picture)]);
      await this.run(this.python, [script, join(this.folder, "code", "common"), this.parts.models, source, out, String(seed), offload ? "1" : "0"], signal, {
        cwd: work,
        env: { CUDA_DEVICE_ORDER: "PCI_BUS_ID", CUDA_VISIBLE_DEVICES: String(gpu.index), PYTHONIOENCODING: "utf-8", PYTHONUNBUFFERED: "1" },
        onStart: (run) => (this.running = { pid: run.pid, gpu, stop: () => run.stop() }),
      }, ({ stage, share }) => onProgress({ stage, share, card }));
      const list = JSON.parse(await readFile(join(out, listFile), "utf8")) as { width: number; height: number; layers: (Omit<PictureLayers["layers"][number], "image"> & { file: string })[] };
      return {
        width: list.width, height: list.height,
        layers: await Promise.all(list.layers.map(async ({ file, ...layer }) => ({ ...layer, image: `data:image/png;base64,${(await readFile(file)).toString("base64")}` }))),
      };
    } finally {
      this.running = null;
      await rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  }

  async stop(): Promise<void> {
    this.job?.stop.abort();
    await this.running?.stop();
  }

  async remove(): Promise<void> {
    await this.stop();
    this.here = false;
    this.job = null;
    await this.last;
    for (const folder of [this.folder, this.parts.models]) await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
