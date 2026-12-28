// audio.cpp for the AI Node (docs/ai.md, Audio models): installs `audiocpp_server` from its own releases, in the build
// for this computer's graphics, and runs it for one model at a time.
import type { VoiceFiles } from "./voices";
import { chmod, mkdir, rm, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { join } from "node:path";
import { shortestRedo, type AudioAction } from "../core/audioSpec";
import type { AudioModelEntry } from "./audioModels";
import { cudaVersion, matchCards, pickBackend, type Backend, type Gpu, type Hardware } from "./hardware";
import { download, sha256Of } from "./huggingface";
import { findFile, unpackFlat } from "./llama";
import type { MadeFile } from "./mediaJobs";
import type { Launched } from "./runtime";

const newest = "https://api.github.com/repos/0xShug0/audio.cpp/releases/latest";
export const audioServerName = process.platform === "win32" ? "audiocpp_server.exe" : "audiocpp_server";

export interface AudioInstall { build: string; backend: Backend; server: string }

// CUDA builds are made for Windows only (Linux's is for Colab); Vulkan runs on NVIDIA, AMD and Intel cards alike.
export function audioBackend(hardware: Hardware): Backend {
  const picked = pickBackend(hardware);
  if (picked !== "cuda") return picked;
  return hardware.platform === "win32" && cudaVersion(hardware.cuda) >= 12.04 ? "cuda" : "vulkan";
}

// The archives to unpack for a backend, in order (the CUDA runtime's libraries come in one of their own).
export function audioAssetsFor(names: string[], hardware: Hardware): string[] {
  const backend = audioBackend(hardware);
  const system = hardware.platform === "darwin" ? "macos" : hardware.platform === "win32" ? "windows" : "ubuntu";
  const cuda = cudaVersion(hardware.cuda) >= 13.03 ? "cuda13.3" : "cuda12.4";
  const build = `${system}-${hardware.arch}-${backend === "cuda" ? cuda : backend}`.replaceAll(".", "\\.");
  const named = (ending: string) => names.find((n) => new RegExp(`^audio-.+-bin-${build}${ending}\\.(zip|tar\\.gz)$`).test(n));
  // The usual builds need AVX-512, which most processors lack. The portable ones run anywhere.
  const main = (hardware.cpu.avx512 ? undefined : named("-portable")) ?? named("");
  if (!main) return [];
  const runtime = backend === "cuda" ? names.find((n) => new RegExp(`(^|-)cudart-.*${build}\\.zip$`).test(n)) : undefined;
  return runtime ? [main, runtime] : [main];
}

export async function installAudio(dir: string, hardware: Hardware, onProgress: (text: string, done: number, total: number | null) => void,
  signal: AbortSignal): Promise<AudioInstall> {
  const response = await fetch(newest, { headers: { Accept: "application/vnd.github+json" }, signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`GitHub answered ${response.status} for audio.cpp's releases.`);
  const release = await response.json() as { tag_name: string; assets: { name: string; browser_download_url: string; digest?: string | null }[] };
  const build = release.tag_name;
  const backend = audioBackend(hardware);
  const wanted = audioAssetsFor(release.assets.map((a) => a.name), hardware);
  if (!wanted.length) throw new Error(`audio.cpp ${build} has no ${backend} build for this computer.`);
  const target = join(dir, "audio.cpp", `${build}-${backend}`);
  await rm(target, { recursive: true, force: true });
  await mkdir(target, { recursive: true });
  for (const name of wanted) {
    const archive = join(dir, "audio.cpp", name);
    const asset = release.assets.find((a) => a.name === name)!;
    await download(asset.browser_download_url, archive, (done, total) => onProgress(name, done, total), signal);
    const digest = asset.digest?.replace(/^sha256:/, "");
    if (digest && await sha256Of(archive) !== digest) {
      await rm(archive, { force: true });
      throw new Error(`${name} is damaged. Try again.`);
    }
    onProgress(`Unpacking ${name}`, 0, null);
    await unpackFlat(archive, target);
    await rm(archive, { force: true });
  }
  const server = await findFile(target, audioServerName);
  if (!server) throw new Error(`The ${backend} build of audio.cpp ${build} has no ${audioServerName}.`);
  if (process.platform !== "win32") await chmod(server, 0o755);
  return { build, backend, server };
}

// A card by the number audio.cpp gives it for a backend.
export interface AudioCard { index: number; gpu: Gpu }

// The cards in `--list-devices --json`, among other output on lines of their own.
export function audioCards(listed: string, backend: Backend, gpus: Gpu[]): AudioCard[] {
  type Device = { backend: string; index: number; description?: string; name?: string; type?: string; pci_bus_id?: string; memory?: { total_bytes?: number; free_bytes?: number } };
  const line = listed.split("\n").find((l) => l.trim().startsWith("{"));
  let devices: Device[];
  try {
    devices = (JSON.parse(line ?? "{}") as { devices?: Device[] }).devices ?? [];
  } catch {
    return [];
  }
  const own = devices.filter((d) => d.backend === backend && d.type !== "cpu");
  const slot = (d: Device) => gpus.find((g) => g.slot && g.slot === d.pci_bus_id?.toLowerCase()) ?? null;
  const matched = matchCards(own.map((d) => ({ label: d.description ?? d.name ?? "", memory: d.memory?.total_bytes, free: d.memory?.free_bytes })), gpus);
  return own.flatMap((d, i) => {
    const gpu = slot(d) ?? matched[i];
    return gpu ? [{ index: d.index, gpu }] : [];
  });
}

export const audioNeed = (entry: AudioModelEntry) => entry.size + entry.work;

// The card with the most free memory a model fits on whole, or null for the processor: audio.cpp doesn't split one.
export function placeAudio(cards: AudioCard[], need: number): AudioCard | null {
  const best = cards.filter((c) => !c.gpu.off).toSorted((a, b) => (b.gpu.free ?? b.gpu.memory) - (a.gpu.free ?? a.gpu.memory))[0];
  return best && (best.gpu.free ?? best.gpu.memory) >= need ? best : null;
}

const readId = (entry: AudioModelEntry) => `${entry.id}-read`;

export function serverConfig(entry: AudioModelEntry, path: string, port: number, backend: Backend, card: AudioCard | null, threads: number): Record<string, unknown> {
  return {
    host: "127.0.0.1", port, ui: false, backend: card ? backend : "cpu", device: card?.index ?? 0, threads,
    lazy_load: true, max_loaded_models: 1, cancel_on_disconnect: true,
    // 0: a request waits as long as it takes.
    busy_timeout_ms: 0,
    models: [[entry.id, entry.task], ...(entry.readTask ? [[readId(entry), entry.readTask]] : [])].map(([id, task]) => ({ id, family: entry.family, path, task, mode: "offline" })),
  };
}

// What a request asks for, as the AI Node takes it. `audio` is a WAV in base64; times are seconds in it.
export interface AudioRequest {
  action: AudioAction;
  prompt: string;
  negativePrompt?: string;
  lyrics?: string;
  seconds?: number;
  seed?: number;
  steps?: number;
  bpm?: number;
  key?: string;
  voice?: string;
  // How speech is said, or the voice to make.
  direction?: string;
  language?: string;
  audio?: string;
  from?: number;
  to?: number;
  // How much of the tune a restyle keeps, 0 to 1.
  keep?: number;
  // The instrument to add.
  layer?: string;
  // The voice to say it in, by its id (voices.ts), and how many semitones to move it by.
  savedVoice?: string;
  pitch?: number;
}

// The sample rate and length of a WAV, or null when it isn't one.
export function wavInfo(wav: Buffer): { rate: number; seconds: number } | null {
  if (wav.length < 44 || wav.toString("latin1", 0, 4) !== "RIFF" || wav.toString("latin1", 8, 12) !== "WAVE") return null;
  let bytesPerSecond = 0;
  let rate = 0;
  for (let at = 12; at + 8 <= wav.length;) {
    const id = wav.toString("latin1", at, at + 4);
    const size = wav.readUInt32LE(at + 4);
    if (id === "fmt " && at + 20 <= wav.length) {
      rate = wav.readUInt32LE(at + 12);
      bytesPerSecond = wav.readUInt32LE(at + 16);
    }
    if (id === "data") return bytesPerSecond ? { rate, seconds: Math.min(size, wav.length - at - 8) / bytesPerSecond } : null;
    at += 8 + size + (size % 2);
  }
  return null;
}

const randomSeed = () => Math.floor(Math.random() * 2 ** 31);
const routes: Partial<Record<AudioAction, string>> = { make: "text2music", restyle: "cover", redo: "repaint", extend: "repaint", layer: "lego" };

function musicOptions(entry: AudioModelEntry, request: AudioRequest, source: { seconds: number } | null): Record<string, unknown> {
  const { spec } = entry;
  const lyrics = request.lyrics?.trim();
  const length = Math.min(spec.mostSeconds, Math.max(5, request.seconds ?? spec.seconds));
  return {
    route: routes[request.action],
    lyrics: lyrics || "[Instrumental]",
    // Its planner may rewrite a description of singing into one without.
    ...(lyrics ? { use_cot_caption: false } : {}),
    language: request.language ?? "en",
    num_inference_steps: spec.fixedSteps ? spec.steps : request.steps ?? spec.steps,
    ...(spec.fixedSteps ? {} : { guidance_scale: 7 }),
    ...(request.bpm ? { bpm: Math.round(request.bpm) } : {}),
    ...(request.key ? { keyscale: request.key } : {}),
    ...(request.negativePrompt && spec.negatives ? { negative_prompt: request.negativePrompt } : {}),
    ...(request.action === "make" ? { duration_sec: length } : {}),
    ...(request.action === "restyle" ? { audio_cover_strength: Math.min(1, Math.max(0, request.keep ?? 0.8)) } : {}),
    ...(request.action === "redo" ? { repainting_start: request.from, repainting_end: request.to } : {}),
    // Remaking a part past the end of the sound makes more of it.
    ...(request.action === "extend" ? { repainting_start: source!.seconds, repainting_end: source!.seconds + (request.seconds ?? 20) } : {}),
    ...(request.action === "layer" ? { track_name: request.layer } : {}),
  };
}

// How much of an RVC voice's index is mixed in: more is closer to the voice, and less clear.
const indexBlend = 0.5;

function voiceRequest(entry: AudioModelEntry, request: AudioRequest, voice: VoiceFiles, seed: number): Record<string, unknown> {
  const audio = { audio_base64: request.audio };
  if (voice.kind === "rvc") return { model: entry.id, request: { ...audio, options: {
    voice_model_path: voice.path, semitone_shift: Math.round(Math.min(24, Math.max(-24, request.pitch ?? 0))),
    ...(voice.index ? { retrieval_index_file: voice.index, retrieval_blend: indexBlend } : {}),
  } } };
  const reference = { voice_ref: { type: "path", path: voice.path }, options: { seed } };
  return request.action === "make"
    ? { model: readId(entry), request: { text: request.prompt, language: request.language ?? "en", ...reference } }
    : { model: entry.id, request: { ...audio, ...reference } };
}

// audio.cpp's `POST /v1/tasks/run`. Models turn away options they don't know, so each gets only its own.
export function taskRequest(entry: AudioModelEntry, request: AudioRequest, voice?: VoiceFiles): Record<string, unknown> {
  const { spec } = entry;
  const source = request.audio ? wavInfo(Buffer.from(request.audio, "base64")) : null;
  if (request.action !== "make") {
    if (!source) throw new Error("Give the sound to change as a WAV.");
    if (source.rate !== spec.rate) throw new Error(`${entry.name} takes sound at ${spec.rate} Hz.`);
    const whole = source.seconds + (request.action === "extend" ? request.seconds ?? 20 : 0);
    if (whole > spec.mostSeconds + 1) throw new Error(`${entry.name} takes at most ${spec.mostSeconds} seconds.`);
  }
  if (request.action === "redo" && !(request.from! >= 0 && request.to! <= source!.seconds + 0.1 && request.to! - request.from! >= shortestRedo))
    throw new Error("Pick a part of the sound to make anew, at least a second long.");
  if (request.action === "layer" && !request.layer) throw new Error("Pick the instrument to add.");
  const seed = Math.round(request.seed ?? randomSeed());
  const audio = request.audio ? { audio_base64: request.audio } : {};
  if (spec.kind === "voice") {
    if (!voice) throw new Error("Pick a voice.");
    return voiceRequest(entry, request, voice, seed);
  }
  if (spec.kind === "split") return { model: entry.id, request: audio };
  const options = spec.kind === "music" ? musicOptions(entry, request, source)
    : spec.kind === "effect" ? {
      duration_sec: Math.round(Math.min(spec.mostSeconds, Math.max(0.5, request.seconds ?? spec.seconds)) * 10) / 10, num_steps: request.steps ?? spec.steps,
      ...(request.negativePrompt ? { negative_prompt: request.negativePrompt } : {}),
    } : {
      ...(spec.voices ? { voice_id: request.voice ?? spec.voices[0] } : {}),
      ...(request.direction ? { instruct: request.direction } : {}),
    };
  return {
    model: entry.id,
    request: { text: request.prompt, ...(spec.kind === "speech" && request.language ? { language: request.language } : {}), ...audio, options: { ...options, seed } },
  };
}

export type AudioState = "loading" | "ready" | "failed";
interface TaskResult { audio?: string; named_audio_outputs?: { id: string; audio: string }[]; error?: { message?: string } | string }

// The running `audiocpp_server`, with one model.
export class AudioRun {
  state: AudioState = "loading";
  error: string | null = null;
  private readonly log: string[] = [];
  // Hangs up on what it is asked when it is stopped: it may finish a request before it ends.
  private readonly ending = new AbortController();

  constructor(private readonly server: Launched, readonly entry: AudioModelEntry, readonly card: AudioCard | null) {
    server.onOutput((text) => {
      this.log.push(...text.split("\n").filter(Boolean));
      this.log.splice(0, Math.max(0, this.log.length - 40));
    });
    server.onExit((code, error) => {
      if (this.ending.signal.aborted) return;
      this.state = "failed";
      this.error = error ?? `audio.cpp stopped (${code ?? "signal"}): ${this.lastLines()}`;
    });
  }

  get pid(): number | null {
    return this.server.pid;
  }

  private lastLines(): string {
    return this.log.filter((l) => /error|failed|unable|out of memory/i.test(l)).slice(-3).join(" ") || this.log.slice(-2).join(" ");
  }

  async waitReady(): Promise<void> {
    const until = Date.now() + 60_000;
    while (this.state === "loading" && !this.ending.signal.aborted && Date.now() < until) {
      if (await fetch(`http://${this.server.host}:${this.server.port}/health`, { signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false)) {
        if (this.state === "loading") this.state = "ready";
        break;
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    if (this.ending.signal.aborted) throw new Error("Stopped.");
    if (this.state === "ready") return;
    const error = this.error ?? "audio.cpp didn't start within a minute.";
    await this.stop();
    this.state = "failed";
    this.error = error;
    throw new Error(error);
  }

  // Runs one request to its end. It is stopped by hanging up, which audio.cpp notices before its next step.
  async make(request: AudioRequest, signal: AbortSignal, voice?: VoiceFiles): Promise<MadeFile[]> {
    const { status, text } = await this.post("/v1/tasks/run", JSON.stringify(taskRequest(this.entry, request, voice)), signal);
    let result: TaskResult;
    try {
      result = JSON.parse(text) as TaskResult;
    } catch {
      throw new Error(`audio.cpp answered ${status}.`);
    }
    const problem = typeof result.error === "string" ? result.error : result.error?.message;
    if (status >= 400 || problem) throw new Error(`audio.cpp failed: ${problem ?? status}`);
    const made = [...(result.named_audio_outputs ?? []), ...(result.audio && !result.named_audio_outputs?.length ? [{ id: "", audio: result.audio }] : [])];
    if (!made.length) throw new Error("audio.cpp gave no sound.");
    return made.map(({ id, audio }) => ({ type: "audio/wav", data: Buffer.from(audio, "base64"), ...(id ? { name: id } : {}) }));
  }

  // Not fetch: that gives up when an answer takes over five minutes to start.
  private post(path: string, body: string, asker: AbortSignal): Promise<{ status: number; text: string }> {
    const signal = AbortSignal.any([asker, this.ending.signal]);
    return new Promise((resolve, reject) => {
      const data = Buffer.from(body);
      const asked = httpRequest({
        host: this.server.host, port: this.server.port, path, method: "POST", signal, headers: { "Content-Type": "application/json", "Content-Length": data.length },
      }, (answer) => {
        const chunks: Buffer[] = [];
        answer.on("data", (chunk: Buffer) => chunks.push(chunk));
        answer.on("end", () => resolve({ status: answer.statusCode ?? 502, text: String(Buffer.concat(chunks)) }));
        answer.on("error", (e) => reject(signal.aborted ? new Error("Stopped.") : e));
      });
      asked.on("error", (e) => reject(signal.aborted ? new Error("Stopped.") : new Error(this.error ?? (this.lastLines() || e.message))));
      asked.end(data);
    });
  }

  stop(): Promise<void> {
    this.ending.abort();
    return this.server.stop();
  }
}

export async function writeServerConfig(dir: string, config: Record<string, unknown>): Promise<string> {
  const path = join(dir, "audio.cpp", "server.json");
  await mkdir(join(dir, "audio.cpp"), { recursive: true });
  await writeFile(path, JSON.stringify(config, null, 2), { mode: 0o600 });
  return path;
}
