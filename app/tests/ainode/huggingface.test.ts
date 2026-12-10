import { describe, expect, it } from "vitest";
import { choicesOf } from "../../src/ainode/huggingface";
import { bestChoice, defaultContext, modelId } from "../../src/ainode/service";
import type { Hardware } from "../../src/ainode/hardware";

describe("Hugging Face choices", () => {
  it("groups a repo's files into quantizations, parts and the vision projector", () => {
    const choices = choicesOf([
      { path: "README.md", size: 1 },
      { path: "Model-Q4_K_M.gguf", size: 400 },
      { path: "Model-Q8_0.gguf", size: 800 },
      { path: "BF16/Model-BF16-00001-of-00002.gguf", size: 1000 },
      { path: "BF16/Model-BF16-00002-of-00002.gguf", size: 600 },
      { path: "mmproj-Model-f16.gguf", size: 50 },
      { path: "mmproj-Model-Q8_0.gguf", size: 30 },
      { path: "mtp-Model-Q8_0.gguf", size: 20 },
      { path: "imatrix.gguf", size: 5 },
      { path: "MTP/mtp-Model-Q4_0.gguf", size: 7 },
      { path: "dflash-Model-BF16.gguf", size: 9 },
      { path: "MTP/mtp-Model-shared-Q4_K_M.gguf", size: 11 },
      { path: "imatrix_unsloth.gguf", size: 2 },
    ]);
    expect(choices.map((c) => [c.quant, c.size])).toEqual([["Q4_K_M", 450], ["Q8_0", 850], ["BF16", 1650]]);
    expect(choices[2].files).toEqual(["BF16/Model-BF16-00001-of-00002.gguf", "BF16/Model-BF16-00002-of-00002.gguf"]);
    expect(choices[0].mmproj).toBe("mmproj-Model-f16.gguf");
  });

  it("reads float names", () => {
    expect(choicesOf([{ path: "Qwen2.5-0.5B-Instruct-fp16.gguf", size: 1 }])[0].quant).toBe("FP16");
  });

  it("names models plainly and uniquely", () => {
    expect(modelId("unsloth/Qwen3-8B-GGUF", "Q4_K_M", [])).toBe("qwen3-8b-q4_k_m");
    expect(modelId("unsloth/Qwen3-8B-GGUF", "Q4_K_M", ["qwen3-8b-q4_k_m"])).toBe("qwen3-8b-q4_k_m-2");
  });

  it("picks the largest usual context that stays on the graphics card, never under 16k when the model takes it", () => {
    const gib = 1024 ** 3;
    const hardware = { gpus: [{ vendor: "nvidia", name: "", memory: 8 * gib, free: 8 * gib }], ram: 32 * gib } as Hardware;
    const info = { architecture: "x", name: null, layers: 36, trainedContext: 40960, kvLayerBytes: 4096, attentionLayers: 36, fullLayers: 36, slidingWindow: null };
    expect(defaultContext(hardware, 5 * gib, info)).toBe(16384);
    expect(defaultContext(hardware, 9 * gib, info)).toBe(16384);
    expect(defaultContext(hardware, 1 * gib, info)).toBe(32768);
    expect(defaultContext(hardware, 1 * gib, { ...info, trainedContext: 2048 })).toBe(2048);
  });
});

describe("best choice", () => {
  const gib = 1024 ** 3;
  const hardware = { gpus: [{ vendor: "nvidia", name: "", memory: 8 * gib, free: 8 * gib }], ram: 32 * gib } as Hardware;
  const choice = (quant: string, size: number) => ({ quant, size: size * gib, files: [], mmproj: null });
  it("takes the best that fits on the card, never full precision or 2-bit", () => {
    expect(bestChoice(hardware, [choice("Q2_K", 3), choice("Q4_K_M", 5), choice("Q6_K", 6), choice("Q8_0", 8), choice("BF16", 16)])).toMatchObject({ quant: "Q6_K", fit: "gpu" });
    expect(bestChoice(hardware, [choice("IQ2_XS", 6), choice("Q4_K_M", 15), choice("Q8_0", 28)])).toMatchObject({ quant: "Q4_K_M", fit: "partly" });
    expect(bestChoice(hardware, [choice("BF16", 2)])).toBeNull();
  });
});
