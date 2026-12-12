// Segment Anything 2.1 (tiny), for masks from clicks (docs/ai.md, Segment Anything): run by ONNX Runtime's
// WebAssembly build, on an AI Node or on this device. The picture is looked at once (the encoder, seconds), then each
// set of points or a box makes a mask (the decoder, a tenth of a second). Pictures are squashed to 1024 by 1024 and
// masks come back at 256 by 256; callers scale both ways.
import type * as Ort from "onnxruntime-web";

export const samSide = 1024;
// The side of the masks the app's segmenters give (core/ai/segment.ts, canvas/regions.ts).
export const clickMaskSide = 256;
export const samMaskSide = 256;

export interface SamFile { name: string; url: string; sha256: string; size: number }
export type SamVariant = "fp16" | "int8";

const ortVersion = "1.31.1";
const modelBase = "https://huggingface.co/onnx-community/sam2.1-hiera-tiny-ONNX/resolve/b9034919d2d898944252ac8984061e0efa48ed21/onnx";
const file = (name: string, sha256: string, size: number, base = modelBase): SamFile => ({ name, url: `${base}/${name}`, sha256, size });
const ortBase = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ortVersion}/dist`;

// ONNX Runtime's WebAssembly: the plain build, and the one its WebGPU build loads.
export const ortWasm = {
  cpu: file("ort-wasm-simd-threaded.wasm", "4b884c203b0fa48d057be3332c65513ff85aa3c5bddd6946acc0fab7ecda001d", 14_848_852, ortBase),
  webgpu: file("ort-wasm-simd-threaded.asyncify.wasm", "ca319e9539cd0f1e291cf56074760121eaf39650f5dbf84b6e52c07f4b2944ec", 28_747_738, ortBase),
};

// fp16 for graphics cards, int8 for processors.
export const samModels: Record<SamVariant, { encoder: SamFile[]; decoder: SamFile[] }> = {
  fp16: {
    encoder: [
      file("vision_encoder_fp16.onnx", "7773e79d589dada8e1e630cc7eb18b17b2c5b4faeb1eaab5ebf9df618ecbd50a", 314_925),
      file("vision_encoder_fp16.onnx_data", "a4dd3759e9b6a476d991fb3493787992e78777e51462695e1bede71ae258103e", 67_005_504),
    ],
    decoder: [
      file("prompt_encoder_mask_decoder_fp16.onnx", "00ac7200451f246e8307aa1a1648113f47dc45625738406403a0e6b86c69fc55", 229_799),
      file("prompt_encoder_mask_decoder_fp16.onnx_data", "027b457a53f5bd76bb401c59555448451d04b4eab6d2f6a6758406b40133ee2c", 10_454_016),
    ],
  },
  int8: {
    encoder: [
      file("vision_encoder_quantized.onnx", "8800fdd04b9045cb6060ba8962b83c78ce9bb0976da8f030afa073467a888524", 441_167),
      file("vision_encoder_quantized.onnx_data", "ea1f677596dc82cef0dc317d78135d892f4b26e20a4439f899aa58d84965b324", 52_573_088),
    ],
    decoder: [
      file("prompt_encoder_mask_decoder_quantized.onnx", "a5f31dba5a7f03203dc3a130fdd7766f0fea952eb4aac1f55458549170eb51ff", 290_416),
      file("prompt_encoder_mask_decoder_quantized.onnx_data", "fdb3179a32388267a944a416c0f992c77a138b69a4bfd94f0bbf7089430d7489", 8_662_016),
    ],
  },
};

export const samFiles = (variant: SamVariant, wasm: SamFile) => [wasm, ...samModels[variant].encoder, ...samModels[variant].decoder];
export const sizeOf = (files: SamFile[]) => files.reduce((sum, f) => sum + f.size, 0);

// Points and box in the 1024 by 1024 picture; `include: false` points keep their place out of the mask.
export interface SamPrompt {
  points: { x: number; y: number; include: boolean }[];
  box?: { x0: number; y0: number; x1: number; y1: number } | null;
}

const mean = [0.485, 0.456, 0.406];
const deviation = [0.229, 0.224, 0.225];

// The encoder's input from a 1024 by 1024 picture, as RGB (3 bytes a pixel) or RGBA (4).
export function samPixels(bytes: Uint8Array | Uint8ClampedArray, channels: 3 | 4): Float32Array {
  const area = samSide * samSide;
  const out = new Float32Array(3 * area);
  for (let i = 0; i < area; i++)
    for (let c = 0; c < 3; c++) out[c * area + i] = (bytes[i * channels + c]! / 255 - mean[c]!) / deviation[c]!;
  return out;
}

// RGB bytes of an RGBA picture, a quarter smaller to send.
export function rgbOf(rgba: Uint8Array | Uint8ClampedArray): Uint8Array {
  const out = new Uint8Array((rgba.length / 4) * 3);
  for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) {
    out[j] = rgba[i]!;
    out[j + 1] = rgba[i + 1]!;
    out[j + 2] = rgba[i + 2]!;
  }
  return out;
}

// The best of the decoder's three masks (by its own score) as 0..255 per pixel: how likely it is inside.
export function bestMask(scores: Float32Array, masks: Float32Array): Uint8Array {
  let best = 0;
  for (let i = 1; i < scores.length; i++) if (scores[i]! > scores[best]!) best = i;
  const area = samMaskSide * samMaskSide;
  const out = new Uint8Array(area);
  for (let i = 0; i < area; i++) out[i] = Math.round(255 / (1 + Math.exp(-masks[best * area + i]!)));
  return out;
}

export interface SamBytes { encoder: Uint8Array[]; decoder: Uint8Array[] }
export type SamEmbedding = Record<string, Ort.Tensor>;

// Both halves of the model, loaded with `ort` (onnxruntime-web, its WebAssembly already set up).
export class SamModel {
  private constructor(private readonly ort: typeof Ort, private readonly encoder: Ort.InferenceSession, private readonly decoder: Ort.InferenceSession) {}

  static async load(ort: typeof Ort, variant: SamVariant, bytes: SamBytes, providers: string[] = ["wasm"]): Promise<SamModel> {
    const session = (files: SamFile[], [model, data]: Uint8Array[]) => ort.InferenceSession.create(model!, {
      executionProviders: providers, externalData: [{ path: files[1]!.name, data: data! }],
    });
    // One after the other: the WebGPU backend refuses to create two sessions at once.
    const encoder = await session(samModels[variant].encoder, bytes.encoder);
    const decoder = await session(samModels[variant].decoder, bytes.decoder);
    return new SamModel(ort, encoder, decoder);
  }

  async encode(pixels: Float32Array): Promise<SamEmbedding> {
    const out = await this.encoder.run({ pixel_values: new this.ort.Tensor("float32", pixels, [1, 3, samSide, samSide]) });
    return Object.fromEntries(Object.entries(out).filter(([name]) => name.startsWith("image_embeddings")));
  }

  async decode(embedding: SamEmbedding, prompt: SamPrompt): Promise<Uint8Array> {
    const { Tensor } = this.ort;
    const points = prompt.points.flatMap((p) => [p.x, p.y]);
    const labels: bigint[] = prompt.points.map((p) => (p.include ? 1n : 0n));
    const box = prompt.box ? [prompt.box.x0, prompt.box.y0, prompt.box.x1, prompt.box.y1] : [];
    // The decoder wants at least one point: a box alone goes with a padding point (label -1).
    if (!points.length) {
      points.push(0, 0);
      labels.push(-1n);
    }
    const out = await this.decoder.run({
      ...embedding,
      input_points: new Tensor("float32", Float32Array.from(points), [1, 1, labels.length, 2]),
      input_labels: new Tensor("int64", BigInt64Array.from(labels), [1, 1, labels.length]),
      input_boxes: new Tensor("float32", Float32Array.from(box), [1, box.length ? 1 : 0, 4]),
    });
    return bestMask(out.iou_scores!.data as Float32Array, out.pred_masks!.data as Float32Array);
  }
}
