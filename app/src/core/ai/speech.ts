// Writing down speech with Whisper (core/speech.ts) on this device, once downloaded from Settings > AI or where it is
// used. The sound never leaves the device.
import { createSignal } from "solid-js";
import { ShownError } from "../../api/client";
import { readJson, writeJson } from "../storage";
import { ortWasm } from "../segment";
import { onGraphicsCard, speechFiles, speechModels, speechSize, type SpeechPart, type SpeechVariant } from "../speech";
import { downloadFiles, graphicsAdapter, modelCaches, readFile } from "./deviceFiles";
import type { SpeechWorkerReply, SpeechWorkerRequest } from "./speech.worker";

const storageKey = "ai.speechLocal";
// Set when the graphics card's model failed here, so the small one is offered instead.
const noGpuKey = "ai.speechNoGpu";
const idleMs = 120_000;

const [local, setLocal] = createSignal<SpeechVariant | null>(readJson<SpeechVariant | null>(storageKey, null));
export const localSpeech = local;

// What this device would download: the large model when it has a graphics card, not one played by the processor.
export async function speechPlan(): Promise<{ variant: SpeechVariant; size: number; label: string }> {
  const card = readJson(noGpuKey, false) ? null : await graphicsAdapter();
  const variant: SpeechVariant = !card || card.info?.architecture === "swiftshader" ? "cpu" : card.features.has("shader-f16") ? "gpu16" : "gpu32";
  return { variant, size: speechSize(variant), label: speechModels[variant].label };
}

const setVariant = (variant: SpeechVariant | null) => {
  writeJson(storageKey, variant);
  setLocal(variant);
};

export async function downloadSpeech(onProgress: (share: number) => void, signal: AbortSignal): Promise<void> {
  const { variant } = await speechPlan();
  await downloadFiles(modelCaches.speech, speechFiles(variant), onProgress, signal);
  setVariant(variant);
}

export async function removeSpeech(): Promise<void> {
  letGo();
  setVariant(null);
  await caches.delete(modelCaches.speech);
}

let worker: Worker | null = null;
let failWorker: ((e: Error) => void) | null = null;
let idle: ReturnType<typeof setTimeout> | undefined;
// Ends the worker, which frees the model's memory; the next request loads it again.
function letGo() {
  clearTimeout(idle);
  worker?.terminate();
  worker = null;
  failWorker?.(new Error("The speech model was stopped."));
}

function ask(w: Worker, request: SpeechWorkerRequest, transfer: Transferable[], onProgress?: (share: number) => void): Promise<{ parts: SpeechPart[]; language: string } | undefined> {
  return new Promise((resolve, reject) => {
    failWorker = reject;
    w.onerror = (e) => reject(new Error(e.message || "The speech model stopped."));
    w.onmessage = ({ data }: MessageEvent<SpeechWorkerReply>) => {
      if (data.type === "progress") onProgress?.(data.share);
      else if (data.type === "done") resolve(data.result);
      else reject(new Error(data.error));
    };
    w.postMessage(request, transfer);
  });
}

async function load(variant: SpeechVariant, signal?: AbortSignal): Promise<Worker> {
  const missing = "The speech model's files are missing: download it again in Settings > AI.";
  const { encoder, decoder, vocab } = speechModels[variant];
  const wasm = (await readFile(onGraphicsCard(variant) ? ortWasm.webgpu : ortWasm.cpu, missing)).buffer;
  const bytes = { encoder: await readFile(encoder, missing), decoder: await readFile(decoder, missing), vocab: await readFile(vocab, missing) };
  signal?.throwIfAborted();
  worker = new Worker(new URL("./speech.worker.ts", import.meta.url), { type: "module" });
  await ask(worker, { type: "load", variant, wasm, bytes }, [wasm, ...Object.values(bytes).map((b) => b.buffer)]);
  return worker;
}

export interface SpeechOptions { language?: string; signal?: AbortSignal; onProgress?(share: number): void }
let last: Promise<unknown> = Promise.resolve();

// What is said in a recording (mono, 16 kHz) and when. One recording at a time.
export function transcribe(sound: Float32Array, options: SpeechOptions = {}): Promise<{ parts: SpeechPart[]; language: string }> {
  const work = last.then(() => run(sound, options));
  last = work.catch(() => {});
  return work;
}

async function run(sound: Float32Array, { language, signal, onProgress }: SpeechOptions) {
  const variant = local();
  if (!variant) throw new ShownError("Download the speech model first (Settings > AI).");
  signal?.throwIfAborted();
  clearTimeout(idle);
  signal?.addEventListener("abort", letGo);
  try {
    const w = worker ?? await load(variant, signal);
    const result = (await ask(w, { type: "transcribe", sound, language }, [], onProgress))!;
    idle = setTimeout(letGo, idleMs);
    return result;
  } catch (e) {
    letGo();
    signal?.throwIfAborted();
    console.warn("Speech model failed:", e);
    if (variant === "cpu") throw new ShownError(`The speech model failed: ${(e as Error).message}`);
    writeJson(noGpuKey, true);
    setVariant(null);
    await caches.delete(modelCaches.speech);
    throw new ShownError("The speech model can't run on this graphics card. Download the smaller one, which runs on the processor.");
  } finally {
    signal?.removeEventListener("abort", letGo);
  }
}
