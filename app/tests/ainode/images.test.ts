import { describe, expect, it } from "vitest";
import type { Hardware } from "../../src/ainode/hardware";
import { jobRequest, sdAssetsFor, sdBackend } from "../../src/ainode/sdcpp";
import { civitaiLink, familyOf, pickFile, recipeOf, toVersion } from "../../src/ainode/civitai";
import { imageRequestOf, samPromptOf } from "../../src/ainode/server";
import { imageId } from "../../src/ainode/service";

const gib = 1024 ** 3;
const machine = (over: Partial<Hardware> = {}): Hardware => ({
  platform: "linux", arch: "x64", cuda: "13.2", ram: 32 * gib, freeRam: 20 * gib, freeDisk: 100 * gib,
  cpu: { name: "cpu", cores: 12, avx2: true, avx512: false },
  gpus: [{ vendor: "nvidia", name: "RTX", memory: 8 * gib, free: 7 * gib }], programs: [],
  ...over,
});

const assets = [
  "cudart-sd-bin-win-cu12-x64.zip",
  "sd-master-9e2415c-bin-Darwin-macOS-26.7.3-arm64.zip",
  "sd-master-9e2415c-bin-Linux-Ubuntu-24.04-x86_64-rocm-10.1.0.zip",
  "sd-master-9e2415c-bin-Linux-Ubuntu-24.04-x86_64-vulkan.zip",
  "sd-master-9e2415c-bin-Linux-Ubuntu-24.04-x86_64.zip",
  "sd-master-9e2415c-bin-win-cpu-x64.zip",
  "sd-master-9e2415c-bin-win-cuda12-x64.zip",
  "sd-master-9e2415c-bin-win-vulkan-x64.zip",
];

describe("stable-diffusion.cpp builds", () => {
  it("takes CUDA for NVIDIA cards, Vulkan for other graphics cards, else the CPU build", () => {
    expect(sdBackend(machine())).toBe("cuda12");
    expect(sdBackend(machine({ cuda: "12.4" }))).toBe("vulkan");
    expect(sdBackend(machine({ arch: "arm64" }))).toBe("vulkan");
    expect(sdBackend(machine({ gpus: [...machine().gpus, { vendor: "amd", name: "RX", memory: 16 * gib, free: 15 * gib }] }))).toBe("vulkan");
    expect(sdBackend(machine({ platform: "win32" }))).toBe("cuda12");
    expect(sdBackend(machine({ platform: "win32", cuda: null }))).toBe("vulkan");
    expect(sdBackend(machine({ gpus: [] }))).toBe("cpu");
    expect(sdBackend(machine({ platform: "darwin", arch: "arm64" }))).toBe("metal");
  });

  it("picks the archives for the platform, with the CUDA runtime beside a CUDA build", () => {
    expect(sdAssetsFor(assets, "linux", "x64", "vulkan")).toEqual(["sd-master-9e2415c-bin-Linux-Ubuntu-24.04-x86_64-vulkan.zip"]);
    expect(sdAssetsFor(assets, "linux", "x64", "cpu")).toEqual(["sd-master-9e2415c-bin-Linux-Ubuntu-24.04-x86_64.zip"]);
    expect(sdAssetsFor(assets, "win32", "x64", "cuda12")).toEqual(["sd-master-9e2415c-bin-win-cuda12-x64.zip", "cudart-sd-bin-win-cu12-x64.zip"]);
    expect(sdAssetsFor(assets, "darwin", "arm64", "metal")).toEqual(["sd-master-9e2415c-bin-Darwin-macOS-26.7.3-arm64.zip"]);
    expect(sdAssetsFor(assets, "linux", "arm64", "cpu")).toEqual([]);
  });
});

describe("image requests", () => {
  it("reads the AI Node's request, keeping counts and sizes in range", () => {
    const { model, loras, request } = imageRequestOf({ model: "sd15", prompt: " a fox ", size: "768x512", n: 50, loras: [{ model: "detail" }] });
    expect(model).toBe("sd15");
    expect(loras).toEqual([{ model: "detail", weight: 1 }]);
    expect(request).toMatchObject({ prompt: "a fox", width: 768, height: 512, count: 8 });
    expect(() => imageRequestOf({ prompt: "" })).toThrow();
    expect(() => imageRequestOf({ prompt: "x", size: "huge" })).toThrow();
  });

  it("leaves out what wasn't asked, so the recipe's defaults apply", () => {
    const body = jobRequest({ prompt: "a fox", width: 512, height: 512, count: 1 }, { recipe: "sd1-checkpoint", files: { model: "checkpoints/a.safetensors" } }, []);
    expect(body).not.toHaveProperty("sample_params");
    expect(body).not.toHaveProperty("init_image");
    expect(body.model).toEqual({ recipe: "sd1-checkpoint", models: { model: "checkpoints/a.safetensors" } });
    const edit = jobRequest({ prompt: "a fox", width: 512, height: 512, count: 1, steps: 30, cfgScale: 5, image: "AAAA", mask: "BBBB" },
      { recipe: "sd1-checkpoint", files: { model: "m" } }, [{ path: "detail.safetensors", weight: 0.5 }]);
    expect(edit).toMatchObject({ sample_params: { sample_steps: 30, guidance: { txt_cfg: 5 } }, init_image: "AAAA", mask_image: "BBBB", strength: 0.75 });
    expect(edit.lora).toEqual([{ path: "detail.safetensors", multiplier: 0.5 }]);
    const instructed = jobRequest({ prompt: "make it night", width: 1024, height: 1024, count: 1, image: "AAAA" },
      { recipe: "qwen-image-edit-2511", files: { diffusion_model: "m" }, edit: true }, []);
    expect(instructed.ref_images).toEqual(["AAAA"]);
    expect(instructed).not.toHaveProperty("init_image");
  });

  it("names image models by their model and version", () => {
    expect(imageId("Add More Details - Detail Enhancer", "v1.0", [])).toBe("add-more-details-detail-enhancer-v1.0");
    expect(imageId("Model", "v1", ["model-v1"])).toBe("model-v1-2");
  });
});

describe("Civitai", () => {
  it("maps base models to recipes and families", () => {
    expect(recipeOf("SD 1.5")).toBe("sd1-checkpoint");
    expect(recipeOf("Pony")).toBe("sdxl-checkpoint");
    expect(recipeOf("Flux.1 D")).toBe("flux1-dev");
    expect(recipeOf("Wan Video 14B t2v")).toBeNull();
    expect(familyOf("Illustrious")).toBe(familyOf("SDXL 1.0"));
    expect(familyOf("SD 1.5")).not.toBe(familyOf("SDXL 1.0"));
  });

  it("takes only safetensors files, the primary one first", () => {
    const file = (name: string, primary = false) => ({ name, sizeKB: 1, downloadUrl: `https://x/${name}`, primary, type: "Model" });
    expect(pickFile([file("a.ckpt", true), file("b.safetensors")])?.name).toBe("b.safetensors");
    expect(pickFile([file("a.safetensors"), file("b.safetensors", true)])?.name).toBe("b.safetensors");
    expect(pickFile([file("a.pt", true)])).toBeNull();
  });

  it("reads a version's kind and rating", () => {
    const raw = { id: 1, modelId: 2, name: "v1", baseModel: "SD 1.5", nsfwLevel: 3, model: { name: "Detail", type: "LORA" }, files: [] };
    expect(toVersion(raw)).toMatchObject({ kind: "lora", adult: false, file: null });
    expect(toVersion({ ...raw, nsfwLevel: 7 }).adult).toBe(true);
    expect(toVersion({ ...raw, model: { type: "TextualInversion" } }).kind).toBeNull();
  });

  it("reads what a Civitai link names", () => {
    expect(civitaiLink("https://civitai.com/models/4384/dreamshaper?modelVersionId=128713")).toEqual({ versionId: 128713 });
    expect(civitaiLink("https://civitai.com/models/4384/dreamshaper")).toEqual({ modelId: 4384 });
    expect(civitaiLink(" 87153 ")).toEqual({ versionId: 87153 });
    expect(civitaiLink("https://example.com/models/1")).toBeNull();
  });

  it("takes Segment Anything prompts within the picture", () => {
    expect(samPromptOf({ points: [{ x: 10, y: 20 }, { x: 5, y: 5, include: false }] }))
      .toEqual({ points: [{ x: 10, y: 20, include: true }, { x: 5, y: 5, include: false }], box: null });
    expect(samPromptOf({ box: { x0: 0, y0: 0, x1: 100, y1: 50 } }).box).toEqual({ x0: 0, y0: 0, x1: 100, y1: 50 });
    expect(() => samPromptOf({})).toThrow();
    expect(() => samPromptOf({ points: [{ x: "1", y: 2 }] })).toThrow();
  });
});
