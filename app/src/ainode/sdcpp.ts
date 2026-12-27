// stable-diffusion.cpp for the AI Node (docs/ai.md, Image models): installs `sd-server` from its own releases, in the
// build for this computer's graphics, and runs one server for every image model. It switches models per job, so
// requests name a recipe and files, never a model it loaded at start.
import { execFile } from "node:child_process";
import { chmod, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, normalize, sep } from "node:path";
import { unzipSync } from "fflate";
import { sdImage } from "./containers";
import { download } from "./huggingface";
import type { Hardware } from "./hardware";
import type { Launched } from "./runtime";
import { installSdImage, UnusableImage } from "./sdImageFiles";

const releases = "https://api.github.com/repos/leejet/stable-diffusion.cpp/releases";
export const sdServerName = process.platform === "win32" ? "sd-server.exe" : "sd-server";

export interface SdInstall { build: string; backend: string; server: string }

// CUDA on Windows, and on Linux from its container image (sdImageFiles.ts) when every card is NVIDIA's. Vulkan runs on
// NVIDIA, AMD and Intel cards alike.
export function sdBackend(hardware: Hardware): string {
  if (hardware.platform === "darwin") return "metal";
  const vendors = new Set(hardware.gpus.map((g) => g.vendor));
  if (hardware.platform === "win32" && vendors.has("nvidia") && hardware.cuda && Number(hardware.cuda.split(".")[0]) >= 12) return "cuda12";
  if (hardware.platform === "linux" && hardware.arch === "x64" && sdImage(hardware).backend === "cuda") return "cuda12";
  if (vendors.has("nvidia") || vendors.has("amd") || vendors.has("intel")) return "vulkan";
  return "cpu";
}

// The archives to unpack for a backend, in order (the CUDA runtime's libraries come in one of their own).
export function sdAssetsFor(names: string[], platform: NodeJS.Platform, arch: string, backend: string): string[] {
  const find = (pattern: RegExp) => names.find((n) => pattern.test(n));
  let main: string | undefined;
  if (platform === "darwin") main = arch === "arm64" ? find(/-bin-Darwin-.*-arm64\.zip$/) : undefined;
  else if (platform === "win32") main = arch === "x64" ? find(new RegExp(`-bin-win-${backend}-x64\\.zip$`)) : undefined;
  else if (arch === "x64") main = find(backend === "vulkan" ? /-bin-Linux-.*-x86_64-vulkan\.zip$/ : /-bin-Linux-.*-x86_64\.zip$/);
  if (!main) return [];
  const runtime = backend === "cuda12" ? find(/^cudart-sd-bin-win-cu12-x64\.zip$/) : undefined;
  return runtime ? [main, runtime] : [main];
}

// `tar` reads zips on Windows and macOS. Linux's GNU tar doesn't, and its archives are small enough to unpack in
// memory. Archives with one folder inside give its contents.
export async function unzipTo(archive: string, target: string): Promise<void> {
  await mkdir(target, { recursive: true });
  if (process.platform !== "linux") {
    await new Promise<void>((resolve, reject) => {
      execFile("tar", ["-xf", archive, "-C", target], { windowsHide: true }, (error) => (error ? reject(new Error(`Could not unpack ${archive}: ${error.message}`)) : resolve()));
    });
  } else {
    const files = unzipSync(await readFile(archive));
    for (const [name, data] of Object.entries(files)) {
      if (name.endsWith("/")) continue;
      const path = normalize(name);
      if (isAbsolute(path) || path.split(sep).includes("..")) throw new Error(`${archive} holds a file outside its folder.`);
      await mkdir(dirname(join(target, path)), { recursive: true });
      await writeFile(join(target, path), data);
    }
  }
  const entries = await readdir(target, { withFileTypes: true });
  if (entries.length !== 1 || !entries[0].isDirectory()) return;
  const inner = join(target, entries[0].name);
  for (const entry of await readdir(inner)) await rename(join(inner, entry), join(target, entry));
  await rm(inner, { recursive: true, force: true });
}

async function github(path: string): Promise<any> {
  const response = await fetch(`${releases}${path}`, { headers: { Accept: "application/vnd.github+json" }, signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`GitHub answered ${response.status} for stable-diffusion.cpp's releases.`);
  return response.json();
}

export async function installSd(dir: string, hardware: Hardware, onProgress: (text: string, done: number, total: number | null) => void,
  signal: AbortSignal, current: SdInstall | null = null): Promise<SdInstall> {
  let backend = sdBackend(hardware);
  if (hardware.platform === "linux" && backend === "cuda12") {
    try {
      return { backend, ...await installSdImage(dir, backend, sdServerName, current?.server ?? null, onProgress, signal) };
    } catch (e) {
      // Vulkan is much slower on these cards, so it never takes the place of a CUDA build that works.
      if (!(e instanceof UnusableImage) || current?.backend === backend) throw e;
      console.warn(`${e.message} Installing the Vulkan build instead.`);
      backend = "vulkan";
    }
  }
  const release = await github("/latest");
  const build = String(release.tag_name);
  const assets = release.assets as { name: string; browser_download_url: string }[];
  const wanted = sdAssetsFor(assets.map((a) => a.name), hardware.platform, hardware.arch, backend);
  if (!wanted.length) throw new Error(`stable-diffusion.cpp ${build} has no ${backend} build for this computer.`);
  const target = join(dir, "sd.cpp", `${build}-${backend}`);
  await rm(target, { recursive: true, force: true });
  await mkdir(target, { recursive: true });
  for (const name of wanted) {
    const archive = join(dir, "sd.cpp", name);
    const asset = assets.find((a) => a.name === name)!;
    await download(asset.browser_download_url, archive, (done, total) => onProgress(name, done, total), signal);
    onProgress(`Unpacking ${name}`, 0, null);
    await unzipTo(archive, target);
    await rm(archive, { force: true });
  }
  const server = join(target, sdServerName);
  if (!(await stat(server).catch(() => null))?.isFile()) throw new Error(`The ${backend} build of stable-diffusion.cpp ${build} has no ${sdServerName}.`);
  if (process.platform !== "win32") await chmod(server, 0o755);
  return { build, backend, server };
}

// What an image request asks for, as the AI Node takes it. Images are data URLs or plain base64.
export interface ImageRequest {
  prompt: string;
  negativePrompt?: string;
  width: number;
  height: number;
  count: number;
  seed?: number;
  steps?: number;
  cfgScale?: number;
  sampler?: string;
  clipSkip?: number;
  // An image to start from, with how much of it may change (0 to 1), and a mask of where it may.
  image?: string;
  mask?: string;
  strength?: number;
}

// The files of a model as sd-server names them: paths inside the image models folder.
// `edit`: the model changes the picture it is given by instruction, taking it as a reference image.
export interface SdModel { recipe: string; files: Record<string, string>; edit?: boolean }
export interface SdLora { path: string; weight: number }

// The native job request (sd-server's `POST /sdcpp/v1/img_gen`). Fields left out take the recipe's defaults.
export function jobRequest(request: ImageRequest, model: SdModel, loras: SdLora[]): Record<string, unknown> {
  const sample: Record<string, unknown> = {};
  if (request.steps !== undefined) sample.sample_steps = request.steps;
  if (request.sampler) sample.sample_method = request.sampler;
  if (request.cfgScale !== undefined) sample.guidance = { txt_cfg: request.cfgScale };
  return {
    prompt: request.prompt,
    negative_prompt: request.negativePrompt ?? "",
    width: request.width,
    height: request.height,
    batch_count: request.count,
    seed: request.seed ?? -1,
    ...(request.clipSkip !== undefined ? { clip_skip: request.clipSkip } : {}),
    ...(Object.keys(sample).length ? { sample_params: sample } : {}),
    ...(request.image && model.edit ? { ref_images: [request.image] } : {}),
    ...(request.image && !model.edit ? { init_image: request.image, strength: request.strength ?? 0.75 } : {}),
    ...(request.mask ? { mask_image: request.mask } : {}),
    lora: loras.map((l) => ({ path: l.path, multiplier: l.weight })),
    model: { recipe: model.recipe, models: model.files },
    output_format: "png",
  };
}

// What a video request asks for, as the AI Node takes it. Pictures are data URLs or plain base64; `video` (base64) is
// one to carry on.
export interface VideoRequest {
  prompt: string;
  negativePrompt?: string;
  width: number;
  height: number;
  frames: number;
  seed?: number;
  steps?: number;
  cfgScale?: number;
  first?: string;
  last?: string;
  references?: string[];
  video?: string;
}

// sd-server's `POST /sdcpp/v1/vid_gen`, as an AVI: the one format with sound it writes without ffmpeg.
export function videoJobRequest(request: VideoRequest, model: SdModel, loras: SdLora[]): Record<string, unknown> {
  const sample: Record<string, unknown> = {};
  if (request.steps !== undefined) sample.sample_steps = request.steps;
  if (request.cfgScale !== undefined) sample.guidance = { txt_cfg: request.cfgScale };
  return {
    prompt: request.prompt,
    negative_prompt: request.negativePrompt ?? "",
    width: request.width,
    height: request.height,
    video_frames: request.frames,
    seed: request.seed ?? -1,
    ...(Object.keys(sample).length ? { sample_params: sample } : {}),
    ...(request.first ? { init_image: request.first } : {}),
    ...(request.last ? { end_image: request.last } : {}),
    ...(request.references?.length ? { ref_images: request.references } : {}),
    lora: loras.map((l) => ({ path: l.path, multiplier: l.weight })),
    model: { recipe: model.recipe, models: model.files },
    output_format: "avi",
    output_compression: 95,
  };
}

// `share`: of the whole job (0 to 1), null while it waits its turn. `card`: what it runs on, once that is known.
export interface JobProgress { stage: string; share: number | null; card?: string }
interface StageProgress { stage?: string; pass?: number; completed?: number | null; total?: number | null }
interface Job {
  status: "queued" | "generating" | "completed" | "failed" | "cancelled";
  result: { images?: { b64_json: string }[]; b64_json?: string; media?: { mime_type: string; b64_json?: string }[] } | null;
  error: { message?: string } | null;
  progress?: StageProgress;
}

// How much of a job loading files and reading the prompt take, and what's left once every picture is sampled.
const beforeSampling = 0.1;
const afterSampling = 0.05;

// sd-server counts each stage from zero: every file it loads, every picture it samples (`pictures` of them; 0 for an
// upscale, which works in tiles). Gives the share of the whole job, which never goes back.
export function jobShare(pictures: number): (progress: StageProgress) => number {
  let share = 0;
  let loads = 1;
  let loaded = 0;
  return ({ stage, pass = 0, completed, total }) => {
    const part = total ? Math.min(1, (completed ?? 0) / total) : 0;
    const sampled = pass >= pictures;
    let now = 0;
    if (stage === "loading") {
      if (part < loaded) loads++;
      loaded = part;
      // How many files load isn't known: each takes half of what is left.
      now = beforeSampling * (1 - 0.5 ** (loads - 1 + part));
    } else if (stage === "sampling" && pictures) {
      now = beforeSampling + (1 - beforeSampling - afterSampling) * Math.min(1, (Math.max(1, pass) - 1 + part) / pictures);
    } else if (stage === "tiling" && !pictures) now = beforeSampling + (1 - beforeSampling) * part;
    else if ((stage === "tiling" || stage === "vae_decode") && sampled) now = 1 - afterSampling * (1 - part);
    share = Math.max(share, now);
    return share;
  };
}

// Upscales an image (the `input` bytes) with an ESRGAN model; DGL takes model paths only as literals. Upscalers take
// RGB only, so an alpha channel is dropped.
export const upscaleScript = (modelPath: string) => `fn main(input) {
    upscaler = load_upscaler(${JSON.stringify(modelPath)})
    output = upscale(upscaler, image::decode(input, channels = 3))
    return {data = image::encode(output, format = "png"), mime_type = "image/png"}
}`;

export type SdState = "loading" | "ready" | "failed";
const pollMs = 500;

// sd-server's options: where it listens, the image models folder as it sees it, and what runs on which card
// (imagePlacement.ts; null: its own choice). `ram`: the most GiB of memory it keeps weights in. `widen`: runs FP8
// weights as 16-bit ones, the only way it can merge LoRAs into them on Vulkan; otherwise it works a LoRA out again
// at every step.
export const sdArgs = (host: string, port: number, modelsDir: string, backend: string | null = null, ram: number | null = null, widen = false) =>
  ["--listen-ip", host, "--listen-port", String(port), "--model-dir", modelsDir, ...(backend ? ["--backend", backend] : []), ...(ram ? ["--max-ram", String(ram)] : []),
    ...(widen ? ["--type", "f16", "--lora-apply-mode", "merge"] : [])];
// It reads weights that don't fit from disk, but by itself leaves only 1 GiB free: too little for the jobs' own memory
// and for the other programs, which slow to a crawl or are ended.
export const weightRam = (free: number): number => Math.max(1, Math.round(Math.max(free / 2, free - 12 * 1024 ** 3) / 1024 ** 3));

// The running `sd-server`, as a process or a container. `modelsDir`: the image models folder as it sees it.
export class SdRun {
  state: SdState = "loading";
  error: string | null = null;
  // Jobs sent and not finished, for spreading the work and for stopping when idle.
  waiting = 0;
  private readonly log: string[] = [];
  private stopped = false;

  constructor(private readonly server: Launched, readonly modelsDir: string, onChange: () => void) {
    server.onOutput((text) => {
      this.log.push(...text.split("\n").filter(Boolean));
      this.log.splice(0, Math.max(0, this.log.length - 40));
    });
    server.onExit((code, error) => {
      if (this.state === "failed" || this.stopped) return;
      this.fail(error ?? `sd-server stopped (${code ?? "signal"}): ${this.lastLines()}`, onChange);
    });
    void this.waitReady(onChange);
  }

  get pid(): number | null {
    return this.server.pid;
  }

  get url(): string {
    return `http://${this.server.host}:${this.server.port}`;
  }

  // A file in the image models folder (`relativePath`), as the server sees it.
  inside(relativePath: string): string {
    return `${this.modelsDir}/${relativePath.split(/[\\/]/).join("/")}`;
  }

  private lastLines(): string {
    return this.log.filter((l) => /error|failed|unable|out of memory/i.test(l)).slice(-3).join(" ") || this.log.slice(-2).join(" ");
  }

  private fail(message: string, onChange: () => void) {
    this.state = "failed";
    this.error = message;
    onChange();
  }

  private async waitReady(onChange: () => void) {
    const until = Date.now() + 60_000;
    while (this.state === "loading" && Date.now() < until) {
      const ok = await fetch(`${this.url}/sdcpp/v1/models/status`, { signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false);
      if (ok && this.state === "loading") {
        this.state = "ready";
        onChange();
        return;
      }
      await new Promise((r) => setTimeout(r, 300));
    }
    if (this.state === "loading") {
      this.stop();
      this.fail("sd-server didn't start within a minute.", onChange);
    }
  }

  // Runs a job to its end and gives the images as base64 PNGs. Stopping the signal cancels the job on the server.
  async generate(body: Record<string, unknown>, signal: AbortSignal, onProgress?: (progress: JobProgress) => void): Promise<string[]> {
    const result = await this.run("img_gen", body, Number(body.batch_count) || 1, signal, onProgress);
    return (result?.images ?? []).map((i) => i.b64_json);
  }

  // Runs a DGL script with base64 inputs and gives the images it returns, as base64.
  async script(source: string, inputs: Record<string, string>, signal: AbortSignal, onProgress?: (progress: JobProgress) => void): Promise<string[]> {
    const body = { source, inputs: Object.fromEntries(Object.entries(inputs).map(([name, value]) => [name, { type: "bytes", value }])) };
    const result = await this.run("dgl/jobs", body, 0, signal, onProgress);
    return (result?.media ?? []).filter((m) => m.mime_type.startsWith("image/") && m.b64_json).map((m) => m.b64_json!);
  }

  // A video job, with sd-server's own request or a script: the video in base64.
  async video(path: "vid_gen" | "dgl/jobs", body: Record<string, unknown>, signal: AbortSignal, onProgress?: (progress: JobProgress) => void): Promise<string> {
    const result = await this.run(path, body, 1, signal, onProgress);
    const video = result?.b64_json ?? result?.media?.find((m) => m.mime_type.startsWith("video/"))?.b64_json;
    if (!video) throw new Error("stable-diffusion.cpp gave no video.");
    return video;
  }

  private async run(path: string, body: Record<string, unknown>, pictures: number, signal: AbortSignal, onProgress?: (progress: JobProgress) => void): Promise<Job["result"]> {
    const submitted = await fetch(`${this.url}/sdcpp/v1/${path}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal,
    });
    const job = await submitted.json().catch(() => ({})) as { id?: string; error?: string; message?: string };
    if (!submitted.ok || !job.id) throw new Error(`stable-diffusion.cpp refused the request: ${job.error ?? job.message ?? submitted.status}`);
    const cancel = () => void fetch(`${this.url}/sdcpp/v1/jobs/${job.id}/cancel`, { method: "POST" }).catch(() => {});
    signal.addEventListener("abort", cancel, { once: true });
    this.waiting++;
    const shareOf = jobShare(pictures);
    try {
      for (;;) {
        signal.throwIfAborted();
        const state = await (await fetch(`${this.url}/sdcpp/v1/jobs/${job.id}`, { signal })).json() as Job;
        if (state.status === "completed") return state.result;
        if (state.status === "failed") throw new Error(state.error?.message ?? "stable-diffusion.cpp failed.");
        if (state.status === "cancelled") throw new Error("Stopped.");
        const queued = state.status === "queued";
        onProgress?.({ stage: queued ? "queued" : state.progress?.stage ?? state.status, share: queued ? null : shareOf(state.progress ?? {}) });
        await new Promise((r) => setTimeout(r, pollMs));
      }
    } finally {
      signal.removeEventListener("abort", cancel);
      this.waiting--;
    }
  }

  stop(): Promise<void> {
    this.stopped = true;
    return this.server.stop();
  }
}
