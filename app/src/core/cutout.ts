// BiRefNet (lite, MIT), which finds a picture's subject and gives its mask with soft edges, for removing backgrounds
// (docs/ai.md, Cut-outs). It runs on this device's graphics card through ONNX Runtime's WebGPU build: at 1024 by 1024
// it needs more than the 4 GB its WebAssembly build can hold, so neither the processor nor an AI Node can run it.
import type * as Ort from "onnxruntime-web";
import { ortWasm, type SamFile } from "./segment";

export const cutoutSide = 1024;
export type CutoutVariant = "fp16" | "fp32";

const modelBase = "https://huggingface.co/onnx-community/BiRefNet_lite-ONNX/resolve/de15b22ba131738a16dff04aab8bdf8dc32e3ac1/onnx";
export const cutoutModels: Record<CutoutVariant, SamFile> = {
  fp16: { name: "model_fp16.onnx", url: `${modelBase}/model_fp16.onnx`, sha256: "d39b897ceb16ae654c1731f3dba0cf9b368d9cae74b5a57459b455cc8bfec402", size: 114_538_221 },
  fp32: { name: "model.onnx", url: `${modelBase}/model.onnx`, sha256: "5600024376f572a557870a5eb0afb1e5961636bef4e1e22132025467d0f03333", size: 224_005_088 },
};
export const cutoutFiles = (variant: CutoutVariant) => [ortWasm.webgpu, cutoutModels[variant]];

const mean = [0.485, 0.456, 0.406];
const deviation = [0.229, 0.224, 0.225];

export class CutoutModel {
  private constructor(private readonly ort: typeof Ort, private readonly session: Ort.InferenceSession) {}

  static async load(ort: typeof Ort, model: Uint8Array): Promise<CutoutModel> {
    return new CutoutModel(ort, await ort.InferenceSession.create(model, { executionProviders: ["webgpu"] }));
  }

  // The subject's mask of a 1024 by 1024 RGBA picture: 0 to 255 a pixel.
  async mask(rgba: Uint8ClampedArray): Promise<Uint8Array> {
    const area = cutoutSide * cutoutSide;
    const pixels = new Float32Array(3 * area);
    for (let i = 0; i < area; i++)
      for (let c = 0; c < 3; c++) pixels[c * area + i] = (rgba[i * 4 + c]! / 255 - mean[c]!) / deviation[c]!;
    const out = await this.session.run({ input_image: new this.ort.Tensor("float32", pixels, [1, 3, cutoutSide, cutoutSide]) });
    const logits = out.output_image!.data as Float32Array;
    const mask = new Uint8Array(area);
    for (let i = 0; i < area; i++) mask[i] = Math.round(255 / (1 + Math.exp(-logits[i]!)));
    return mask;
  }
}
