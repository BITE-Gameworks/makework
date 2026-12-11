// Runs the cut-out model (core/cutout.ts) off the page's thread, on the graphics card.
import { CutoutModel } from "../cutout";

export type CutoutWorkerRequest = { type: "load"; wasm: ArrayBuffer; model: Uint8Array } | { type: "mask"; rgba: Uint8ClampedArray };
export type CutoutWorkerReply = { id: number; ok: true; mask?: Uint8Array } | { id: number; ok: false; error: string };

let model: CutoutModel | null = null;

async function handle(request: CutoutWorkerRequest): Promise<Uint8Array | undefined> {
  if (request.type === "load") {
    const ort = await import("onnxruntime-web/webgpu");
    ort.env.wasm.wasmBinary = request.wasm;
    ort.env.wasm.numThreads = 1;
    model = await CutoutModel.load(ort, request.model);
    return;
  }
  if (!model) throw new Error("The cut-out model isn't loaded.");
  return model.mask(request.rgba);
}

self.onmessage = (event: MessageEvent<{ id: number; request: CutoutWorkerRequest }>) => {
  const { id, request } = event.data;
  handle(request).then(
    (mask) => self.postMessage({ id, ok: true, mask } satisfies CutoutWorkerReply),
    (e: unknown) => self.postMessage({ id, ok: false, error: e instanceof Error ? e.message : String(e) } satisfies CutoutWorkerReply),
  );
};
