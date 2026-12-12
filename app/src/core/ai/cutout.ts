// Removing backgrounds with the cut-out model (core/cutout.ts) on this device, once downloaded from Settings > AI or
// paint (kept in the Cache API). Needs WebGPU: the model is too large for the processor's build.
import { createSignal } from "solid-js";
import { readJson, writeJson } from "../storage";
import { ShownError } from "../../api/client";
import { cutoutFiles, cutoutModels, cutoutSide, type CutoutVariant } from "../cutout";
import { ortWasm } from "../segment";
import { fetchChecked } from "./segment";
import type { CutoutWorkerReply, CutoutWorkerRequest } from "./cutout.worker";

const cacheName = "mw-cutout";
// Segment Anything's copy of the same WebGPU runtime, used rather than downloading it twice.
const segmentCache = "mw-segment-anything";
const storageKey = "ai.cutoutLocal";

const [local, setLocal] = createSignal<CutoutVariant | null>(readJson<CutoutVariant | null>(storageKey, null));
export const localCutout = local;

// What this device would download, or null without WebGPU: the 16-bit model when the card computes in 16 bits.
export async function cutoutPlan(): Promise<{ variant: CutoutVariant; size: number } | null> {
  type Adapter = { features: { has(name: string): boolean } };
  const adapter = await (navigator as Navigator & { gpu?: { requestAdapter(): Promise<Adapter | null> } }).gpu?.requestAdapter().catch(() => null);
  if (!adapter) return null;
  const variant: CutoutVariant = adapter.features.has("shader-f16") ? "fp16" : "fp32";
  const size = cutoutFiles(variant).reduce((sum, f) => sum + f.size, 0);
  return { variant, size };
}

async function cached(url: string): Promise<Response | undefined> {
  return (await (await caches.open(cacheName)).match(url)) ?? (await (await caches.open(segmentCache)).match(url));
}

// Downloads the runtime and model; `onProgress` gets 0..1.
export async function downloadCutout(onProgress: (share: number) => void, signal: AbortSignal): Promise<void> {
  const plan = await cutoutPlan();
  if (!plan) throw new ShownError("Removing backgrounds automatically needs a graphics card this app can use (WebGPU).");
  const cache = await caches.open(cacheName);
  let done = 0;
  for (const f of cutoutFiles(plan.variant)) {
    if (await cached(f.url)) {
      done += f.size;
      continue;
    }
    const bytes = await fetchChecked(f, (n) => onProgress((done += n) / plan.size), signal);
    await cache.put(f.url, new Response(bytes));
  }
  writeJson(storageKey, plan.variant);
  setLocal(plan.variant);
}

export async function removeCutout(): Promise<void> {
  worker?.terminate();
  worker = null;
  loading = null;
  writeJson(storageKey, null);
  setLocal(null);
  await caches.delete(cacheName);
}

let worker: Worker | null = null;
let loading: Promise<Worker> | null = null;
let nextId = 0;
const waiting = new Map<number, (reply: CutoutWorkerReply) => void>();

function ask(w: Worker, request: CutoutWorkerRequest, transfer: Transferable[] = []): Promise<Uint8Array | undefined> {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    waiting.set(id, (reply) => (reply.ok ? resolve(reply.mask) : reject(new ShownError(`Removing the background: ${reply.error}`))));
    w.postMessage({ id, request }, transfer);
  });
}

function loadWorker(variant: CutoutVariant): Promise<Worker> {
  loading ??= (async () => {
    const read = async (url: string) => {
      const hit = await cached(url);
      if (!hit) throw new ShownError("The cut-out model's files are missing: download it again in Settings > AI.");
      return new Uint8Array(await hit.arrayBuffer());
    };
    const wasm = (await read(ortWasm.webgpu.url)).buffer;
    const model = await read(cutoutModels[variant].url);
    const w = new Worker(new URL("./cutout.worker.ts", import.meta.url), { type: "module" });
    w.onmessage = (event: MessageEvent<CutoutWorkerReply>) => {
      waiting.get(event.data.id)?.(event.data);
      waiting.delete(event.data.id);
    };
    try {
      await ask(w, { type: "load", wasm, model }, [wasm, model.buffer]);
    } catch (e) {
      w.terminate();
      throw e;
    }
    worker = w;
    return w;
  })();
  loading.catch(() => {
    loading = null;
  });
  return loading;
}

// The subject's mask of a 1024 by 1024 RGBA picture (0 to 255 a pixel), or null when the model isn't downloaded.
export async function cutoutMask(rgba: Uint8ClampedArray): Promise<Uint8Array | null> {
  const variant = local();
  if (!variant) return null;
  if (rgba.length !== cutoutSide * cutoutSide * 4) throw new Error(`Send the picture as ${cutoutSide} by ${cutoutSide} RGBA.`);
  try {
    return (await ask(await loadWorker(variant), { type: "mask", rgba }))!;
  } catch (e) {
    // The runtime can't be used again after a failed run, and it would keep the card's memory.
    worker?.terminate();
    worker = null;
    loading = null;
    for (const reply of waiting.values()) reply({ id: 0, ok: false, error: "The cut-out model stopped." });
    waiting.clear();
    console.warn("Cut-out model failed:", e);
    throw new ShownError("The cut-out model can't run on this graphics card (it needs a lot of its memory). Remove the background by its color instead.");
  }
}
