// stable-diffusion.cpp for the AI Node (docs/ai.md, Image models): installs `sd-server` from its own releases, in the
// build for this computer's graphics, and runs one server for every image model. It switches models per job, so
// requests name a recipe and files, never a model it loaded at start.
import { execFile } from "node:child_process";
import { chmod, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, normalize, sep } from "node:path";
import { unzipSync } from "fflate";
import { download } from "./huggingface";
import type { Hardware } from "./hardware";
import type { Launched } from "./runtime";

const releases = "https://api.github.com/repos/leejet/stable-diffusion.cpp/releases";
export const sdServerName = process.platform === "win32" ? "sd-server.exe" : "sd-server";

export interface SdInstall { build: string; backend: string; server: string }

// CUDA builds are made for Windows only; Vulkan runs on NVIDIA, AMD and Intel cards alike.
export function sdBackend(hardware: Hardware): string {
  if (hardware.platform === "darwin") return "metal";
  const vendors = new Set(hardware.gpus.map((g) => g.vendor));
  if (hardware.platform === "win32" && vendors.has("nvidia") && hardware.cuda && Number(hardware.cuda.split(".")[0]) >= 12) return "cuda12";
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
  signal: AbortSignal): Promise<SdInstall> {
  const release = await github("/latest");
  const build = String(release.tag_name);
  const backend = sdBackend(hardware);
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

export interface JobProgress { stage: string; done: number | null; total: number | null }
interface Job {
  status: "queued" | "generating" | "completed" | "failed" | "cancelled";
  result: { images?: { b64_json: string }[]; media?: { mime_type: string; b64_json?: string }[] } | null;
  error: { message?: string } | null;
  progress?: { stage?: string; completed?: number | null; total?: number | null };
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

// sd-server's options: where it listens and the image models folder, as it sees them.
export const sdArgs = (host: string, port: number, modelsDir: string) => ["--listen-ip", host, "--listen-port", String(port), "--model-dir", modelsDir];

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
    const result = await this.run("img_gen", body, signal, onProgress);
    return (result?.images ?? []).map((i) => i.b64_json);
  }

  // Runs a DGL script with base64 inputs and gives the images it returns, as base64.
  async script(source: string, inputs: Record<string, string>, signal: AbortSignal, onProgress?: (progress: JobProgress) => void): Promise<string[]> {
    const body = { source, inputs: Object.fromEntries(Object.entries(inputs).map(([name, value]) => [name, { type: "bytes", value }])) };
    const result = await this.run("dgl/jobs", body, signal, onProgress);
    return (result?.media ?? []).filter((m) => m.mime_type.startsWith("image/") && m.b64_json).map((m) => m.b64_json!);
  }

  private async run(path: string, body: Record<string, unknown>, signal: AbortSignal, onProgress?: (progress: JobProgress) => void): Promise<Job["result"]> {
    const submitted = await fetch(`${this.url}/sdcpp/v1/${path}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal,
    });
    const job = await submitted.json().catch(() => ({})) as { id?: string; error?: string; message?: string };
    if (!submitted.ok || !job.id) throw new Error(`stable-diffusion.cpp refused the request: ${job.error ?? job.message ?? submitted.status}`);
    const cancel = () => void fetch(`${this.url}/sdcpp/v1/jobs/${job.id}/cancel`, { method: "POST" }).catch(() => {});
    signal.addEventListener("abort", cancel, { once: true });
    this.waiting++;
    try {
      for (;;) {
        signal.throwIfAborted();
        const state = await (await fetch(`${this.url}/sdcpp/v1/jobs/${job.id}`, { signal })).json() as Job;
        if (state.status === "completed") return state.result;
        if (state.status === "failed") throw new Error(state.error?.message ?? "The image failed.");
        if (state.status === "cancelled") throw new Error("The image was stopped.");
        onProgress?.({ stage: state.progress?.stage ?? state.status, done: state.progress?.completed ?? null, total: state.progress?.total ?? null });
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
