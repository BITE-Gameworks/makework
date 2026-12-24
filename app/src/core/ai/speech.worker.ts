// Writes down speech (core/speech.ts) off the page's thread.
import type * as Ort from "onnxruntime-web";
import { onGraphicsCard, SpeechModel, type SpeechBytes, type SpeechPart, type SpeechVariant } from "../speech";

export type SpeechWorkerRequest =
  | { type: "load"; variant: SpeechVariant; wasm: ArrayBuffer; bytes: SpeechBytes }
  | { type: "transcribe"; sound: Float32Array; language?: string };
export type SpeechWorkerReply =
  | { type: "progress"; share: number }
  | { type: "done"; result?: { parts: SpeechPart[]; language: string } }
  | { type: "failed"; error: string };

let model: SpeechModel | null = null;
const reply = (message: SpeechWorkerReply) => self.postMessage(message);

async function handle(request: SpeechWorkerRequest) {
  if (request.type === "load") {
    const ort: typeof Ort = onGraphicsCard(request.variant) ? await import("onnxruntime-web/webgpu") : await import("onnxruntime-web/wasm");
    ort.env.wasm.wasmBinary = request.wasm;
    ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
    model = await SpeechModel.load(ort, request.variant, request.bytes);
    return;
  }
  if (!model) throw new Error("The speech model isn't loaded.");
  return model.transcribe(request.sound, { language: request.language, onProgress: (share) => reply({ type: "progress", share }) });
}

self.onmessage = (event: MessageEvent<SpeechWorkerRequest>) => {
  handle(event.data).then((result) => reply({ type: "done", result }), (e: unknown) => reply({ type: "failed", error: e instanceof Error ? e.message : String(e) }));
};
