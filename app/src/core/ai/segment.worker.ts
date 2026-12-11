// Runs Segment Anything on this device (core/ai/segmentLocal.ts) off the page's thread: looking at a picture takes a
// second on a graphics card and several without one.
import type * as Ort from "onnxruntime-web";
import { SamModel, samPixels, type SamBytes, type SamEmbedding, type SamPrompt, type SamVariant } from "../segment";

export type SegmentWorkerRequest =
  | { type: "load"; variant: SamVariant; gpu: boolean; wasm: ArrayBuffer; bytes: SamBytes }
  | { type: "encode"; picture: string; rgba: Uint8ClampedArray }
  | { type: "decode"; picture: string; prompt: SamPrompt };
export type SegmentWorkerReply = { id: number; ok: true; mask?: Uint8Array } | { id: number; ok: false; error: string };

const kept = 2;
let model: SamModel | null = null;
const pictures = new Map<string, SamEmbedding>();

async function handle(request: SegmentWorkerRequest): Promise<Uint8Array | undefined> {
  if (request.type === "load") {
    const ort: typeof Ort = request.gpu ? await import("onnxruntime-web/webgpu") : await import("onnxruntime-web/wasm");
    ort.env.wasm.wasmBinary = request.wasm;
    ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
    model = await SamModel.load(ort, request.variant, request.bytes, request.gpu ? ["webgpu", "wasm"] : ["wasm"]);
    return;
  }
  if (!model) throw new Error("Segment Anything isn't loaded.");
  if (request.type === "encode") {
    pictures.delete(request.picture);
    pictures.set(request.picture, await model.encode(samPixels(request.rgba, 4)));
    for (const old of pictures.keys()) if (pictures.size > kept) pictures.delete(old);
    return;
  }
  const embedding = pictures.get(request.picture);
  if (!embedding) throw new Error("That picture is no longer kept.");
  return model.decode(embedding, request.prompt);
}

self.onmessage = (event: MessageEvent<{ id: number; request: SegmentWorkerRequest }>) => {
  const { id, request } = event.data;
  handle(request).then(
    (mask) => self.postMessage({ id, ok: true, mask } satisfies SegmentWorkerReply),
    (e: unknown) => self.postMessage({ id, ok: false, error: e instanceof Error ? e.message : String(e) } satisfies SegmentWorkerReply),
  );
};
