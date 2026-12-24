// Segment Anything for the app (core/segment.ts, docs/ai.md): on this device once its files are downloaded from
// Settings > AI (kept in the Cache API), else on one of this member's AI Nodes. Loaded on first use.
import { createSignal } from "solid-js";
import { readJson, writeJson } from "../storage";
import { localFetch } from "../localFetch";
import { ShownError } from "../../api/client";
import { toBase64, fromBase64 } from "../liveText";
import { ortWasm, rgbOf, samFiles, samModels, sizeOf, type SamFile, type SamPrompt, type SamVariant } from "../segment";
import { downloadFiles, graphicsAdapter, modelCaches, readFile } from "./deviceFiles";
import type { SegmentWorkerReply, SegmentWorkerRequest } from "./segment.worker";

const storageKey = "ai.segmentLocal";

interface LocalSegment { variant: SamVariant; gpu: boolean }
const [local, setLocal] = createSignal<LocalSegment | null>(readJson<LocalSegment | null>(storageKey, null));
export const localSegment = local;

// What this device would download: the graphics card's variant when the browser offers WebGPU.
export async function localSegmentPlan(): Promise<LocalSegment & { size: number }> {
  const adapter = await graphicsAdapter();
  // The graphics card's variant computes in 16 bits, which not every card's WebGPU offers.
  const gpu = !!adapter?.features.has("shader-f16");
  const plan = { variant: gpu ? "fp16" as const : "int8" as const, gpu };
  return { ...plan, size: sizeOf(filesOf(plan)) };
}

const filesOf = (plan: LocalSegment): SamFile[] => samFiles(plan.variant, plan.gpu ? ortWasm.webgpu : ortWasm.cpu);

// Downloads the runtime and model for this device; `onProgress` gets 0..1.
export async function downloadLocalSegment(onProgress: (share: number) => void, signal: AbortSignal): Promise<void> {
  const plan = await localSegmentPlan();
  await downloadFiles(modelCaches.segment, filesOf(plan), onProgress, signal);
  writeJson(storageKey, { variant: plan.variant, gpu: plan.gpu });
  setLocal({ variant: plan.variant, gpu: plan.gpu });
}

export async function removeLocalSegment(): Promise<void> {
  worker?.terminate();
  worker = null;
  loading = null;
  writeJson(storageKey, null);
  setLocal(null);
  await caches.delete(modelCaches.segment);
}

// Masks for one picture at a time: `look` at it (1024 by 1024 RGBA), then `mask` points and boxes on it, as 256 by 256
// likelihoods (0..255).
export interface Segmenter {
  where: "device" | "ai-node";
  look(rgba: Uint8ClampedArray): Promise<string>;
  mask(picture: string, prompt: SamPrompt): Promise<Uint8Array>;
}

let worker: Worker | null = null;
let loading: Promise<Worker> | null = null;
let nextId = 0;
const waiting = new Map<number, (reply: SegmentWorkerReply) => void>();

function ask(w: Worker, request: SegmentWorkerRequest, transfer: Transferable[] = []): Promise<Uint8Array | undefined> {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    waiting.set(id, (reply) => (reply.ok ? resolve(reply.mask) : reject(new ShownError(`Segment Anything on this device: ${reply.error}`))));
    w.postMessage({ id, request }, transfer);
  });
}

function loadWorker(plan: LocalSegment): Promise<Worker> {
  loading ??= (async () => {
    const read = (f: SamFile) => readFile(f, "Segment Anything's files are missing: download them again in Settings > AI.");
    const reads = (list: SamFile[]) => Promise.all(list.map(read));
    const wasm = (await read(plan.gpu ? ortWasm.webgpu : ortWasm.cpu)).buffer;
    const bytes = { encoder: await reads(samModels[plan.variant].encoder), decoder: await reads(samModels[plan.variant].decoder) };
    const w = new Worker(new URL("./segment.worker.ts", import.meta.url), { type: "module" });
    w.onmessage = (event: MessageEvent<SegmentWorkerReply>) => {
      waiting.get(event.data.id)?.(event.data);
      waiting.delete(event.data.id);
    };
    const transfer = [wasm, ...bytes.encoder.map((b) => b.buffer), ...bytes.decoder.map((b) => b.buffer)];
    try {
      await ask(w, { type: "load", variant: plan.variant, gpu: plan.gpu, wasm, bytes }, transfer);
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

let pictureCount = 0;

function onDevice(plan: LocalSegment): Segmenter {
  return {
    where: "device",
    look: async (rgba) => {
      const picture = `p${pictureCount++}`;
      await ask(await loadWorker(plan), { type: "encode", picture, rgba });
      return picture;
    },
    mask: async (picture, prompt) => (await ask(await loadWorker(plan), { type: "decode", picture, prompt }))!,
  };
}

function onAiNode(baseUrl: string, apiKey?: string): Segmenter {
  const post = async (path: string, body: unknown) => {
    const response = await localFetch(`${baseUrl.replace(/\/+$/, "")}${path}`, {
      method: "POST", body: JSON.stringify(body),
      headers: { "Content-Type": "application/json", ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) },
    });
    const data = await response.json().catch(() => null) as { id?: string; mask?: string; error?: { message?: string } } | null;
    if (response.status === 404 && path === "/v1/segment/encode") throw new ShownError("This AI Node is older than the app: restart it to update.");
    if (!response.ok) throw new ShownError(`Segment Anything on the AI Node: ${data?.error?.message ?? `it answered ${response.status}.`}`);
    return data!;
  };
  return {
    where: "ai-node",
    look: async (rgba) => (await post("/v1/segment/encode", { pixels: toBase64(rgbOf(rgba)) })).id!,
    mask: async (picture, prompt) => fromBase64((await post("/v1/segment/decode", { id: picture, ...prompt })).mask!),
  };
}

// This device's Segment Anything when downloaded, else an AI Node's, else null.
export async function segmenter(workspaceId?: string): Promise<Segmenter | null> {
  let plan = local();
  let unfit = false;
  if (plan && plan.variant !== (await localSegmentPlan()).variant) {
    await removeLocalSegment();
    plan = null;
    unfit = true;
  }
  if (plan) return onDevice(plan);
  const server = await (await import(".")).aiSegmentServer(workspaceId);
  if (server) return onAiNode(server.baseUrl, server.apiKey);
  if (unfit) throw new ShownError("The Segment Anything downloaded on this device doesn't run on its graphics card, so it was removed: download it again in Settings > AI.");
  return null;
}
