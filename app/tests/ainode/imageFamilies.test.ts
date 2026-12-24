import { describe, expect, it } from "vitest";
import type { Hardware } from "../../src/ainode/hardware";
import { familyOfRepo, loadableFormat, loraFamily, partsFor, recipeDefaultsOf, repoImageChoices, repoLoraChoices, severalFilesOf, variantNamed } from "../../src/ainode/imageFamilies";
import { familyOf, pickFile, recipeOf } from "../../src/ainode/civitai";
import { byBest } from "../../src/ainode/service";

const gib = 1024 ** 3;
const machine = (vram: number): Hardware => ({
  platform: "linux", arch: "x64", cuda: "13.2", ram: 32 * gib, freeRam: 20 * gib, freeDisk: 100 * gib,
  cpu: { name: "cpu", cores: 12, avx2: true, avx512: false },
  gpus: [{ vendor: "nvidia", name: "RTX", memory: vram * gib, free: vram * gib }], programs: [],
});

describe("image models of several files", () => {
  it("finds the family from Civitai's base model or a repo's base model", () => {
    expect(recipeOf("Flux.1 S")).toBe("flux1-schnell");
    expect(familyOf("Flux.1 D")).toBe("flux1");
    const family = (repo: string, bases: string[], tags: string[] = []) => {
      const found = familyOfRepo(repo, bases, tags);
      return found && ("one" in found ? found.one.recipe : found.several.recipe);
    };
    expect(family("unsloth/MiniMax-H3-Image-GGUF", ["MiniMaxAI/MiniMax-H3-Image"])).toBe("minimax-h3-image");
    expect(family("stabilityai/stable-diffusion-xl-base-1.0", [])).toBe("sdxl-checkpoint");
    expect(family("someone/illustrious-mix", ["OnomaAIResearch/Illustrious-XL-v1.0"])).toBe("sdxl-checkpoint");
    expect(family("someone/xl-mix", ["someone/another-mix"], ["stable-diffusion-xl"])).toBe("sdxl-checkpoint");
    expect(family("someone/a-finetune", ["someone/unknown"])).toBeNull();
  });

  it("tells a Qwen-Image finetune by its files, and offers its model without the text encoder", () => {
    const found = familyOfRepo("someone/Qwen-Image-Edit-Mix-2511", [], [], "qwen_image");
    expect(found && "several" in found && found.several.recipe).toBe("qwen-image-edit-2511");
    expect(repoImageChoices([{ path: "text_encoder-Q4_K_M.gguf", size: 4 }, { path: "mix-Q4_K_M.gguf", size: 13 }], false).map((c) => c.path))
      .toEqual(["mix-Q4_K_M.gguf"]);
  });

  it("offers a repo's LoRAs without its merged models, each for the version its name says", () => {
    const files = [{ path: "Edit-2511-Lightning-4steps.safetensors", size: 8e8 }, { path: "edit_fp8_lightning.safetensors", size: 19e9 },
      { path: "edit_split/block_0.safetensors", size: 3e8 }];
    expect(repoLoraChoices(files).map((c) => c.id)).toEqual(["Edit-2511-Lightning-4steps.safetensors"]);
    const [base, edit2511] = [severalFilesOf("Qwen")!, severalFilesOf("Qwen", "edit 2511")!];
    expect(loraFamily(base, "Qwen-Image-Edit-2509-Lightning.safetensors").recipe).toBe("qwen-image-edit-2509");
    expect(loraFamily(edit2511, "my-edit-lora.safetensors").recipe).toBe("qwen-image-edit-2511");
    expect(loraFamily(base, "Qwen-Image-Lightning.safetensors").recipe).toBe("qwen-image");
  });

  it("takes few steps for models with a speed-up merged in", () => {
    expect(recipeDefaultsOf("qwen-image-edit", "Edit Lightning 8steps")).toEqual({ steps: 8, cfg: 1 });
    expect(recipeDefaultsOf("qwen-image-edit", "Edit Rapid AIO")).toEqual({ steps: 4, cfg: 1 });
    expect(recipeDefaultsOf("qwen-image-edit", "Edit trained 20000 steps")).toEqual({ steps: 20, cfg: 4 });
  });

  it("downloads a checkpoint in one file or a GGUF, never diffusers' folders", () => {
    const files = [
      { path: "animagine-xl-4.0.safetensors", size: 6.9e9 }, { path: "unet/diffusion_pytorch_model.safetensors", size: 5.1e9 },
      { path: "diffusion_pytorch_model.safetensors", size: 2.5e9 }, { path: "model-Q4_K_M.gguf", size: 3e9 }, { path: "tiny.safetensors", size: 1e6 },
    ];
    expect(repoImageChoices(files, true).map((c) => c.id)).toEqual(["animagine-xl-4.0.safetensors", "Q4_K_M"]);
    expect(repoImageChoices(files, false).map((c) => c.id)).toEqual(["animagine-xl-4.0.safetensors", "Q4_K_M"]);
  });

  it("takes the largest text encoder that fits on the card", () => {
    const flux = severalFilesOf("Flux.1 D")!;
    const t5 = (vram: number) => partsFor(machine(vram), flux).find((p) => p.slot === "t5xxl")!.file.file;
    expect(t5(24)).toBe("t5xxl_fp16.safetensors");
    expect(t5(8)).toBe("t5-v1_1-xxl-encoder-Q8_0.gguf");
    expect(t5(2)).toBe("t5-v1_1-xxl-encoder-Q4_K_M.gguf");
    expect(partsFor(machine(8), flux).map((p) => p.path)).toContain("vae/Comfy-Org--Z-Image-Turbo/ae.safetensors");
  });

  it("loads GGUF and 32, 16 or 8-bit safetensors, not other packings", () => {
    expect(loadableFormat("GGUF", "nf4", "flux-Q4_K_S.gguf")).toBe(true);
    expect(loadableFormat("SafeTensor", "fp8", "flux_fp8.safetensors")).toBe(true);
    expect(loadableFormat("SafeTensor", "int4", "minimax_h3_image_pruned_w4a8.safetensors")).toBe(false);
    expect(loadableFormat("SafeTensor", "nf4", "flux-nf4.safetensors")).toBe(false);
    expect(loadableFormat("Diffusers", "fp16", "model.zip")).toBe(false);
  });

  it("takes a Civitai diffusion model file it can load", () => {
    const file = (name: string, type: string, fp: string, format = "SafeTensor") => ({ name, sizeKB: 1, downloadUrl: `https://civitai.com/${name}`, type, metadata: { format, fp } });
    const files = [file("w4a8.safetensors", "Diffusion Model", "int4"), file("vae.safetensors", "VAE", "fp16"), file("bf16.safetensors", "Diffusion Model", "bf16")];
    expect(pickFile(files, "MiniMax H3 Image")?.name).toBe("bf16.safetensors");
    expect(pickFile(files, "SD 1.5")).toBeNull();
  });

  it("offers the best quantization first", () => {
    const q = (name: string, size: number, fit: "gpu" | "partly" | "too-large") => ({ name, size, fit });
    const partly = [q("Q2_K", 2, "partly"), q("Q4_K_M", 4, "partly"), q("Q8_0", 8, "partly"), q("Q4_0", 3.8, "partly"), q("Q3_K", 3, "partly")];
    expect(partly.toSorted(byBest).map((v) => v.name)).toEqual(["Q4_0", "Q4_K_M", "Q8_0", "Q2_K", "Q3_K"]);
    const mixed = [q("Q8_0", 8, "partly"), q("BF16", 6, "gpu"), q("Q4_1", 4.85, "gpu"), q("Q5_K_M", 4.62, "gpu"), q("Q4_K_M", 3.85, "gpu")];
    expect(mixed.toSorted(byBest).map((v) => v.name)).toEqual(["Q5_K_M", "Q4_1", "Q4_K_M", "BF16", "Q8_0"]);
  });
});

describe("image model fit", () => {
  it("needs the larger of the text encoders and the model with its VAE, not both", async () => {
    const { imageFit } = await import("../../src/ainode/service");
    const card = (gib: number): Hardware => ({
      platform: "linux", arch: "x64", cuda: "13.2", ram: 32 * 1024 ** 3, freeRam: 20 * 1024 ** 3, freeDisk: 100 * 1024 ** 3,
      cpu: { name: "cpu", cores: 12, avx2: true, avx512: false }, gpus: [{ vendor: "nvidia", name: "RTX", memory: 8 * 1024 ** 3, free: gib * 1024 ** 3 }], programs: [],
    });
    // Z-Image Turbo Q4_K_M with a 4.3 GB text encoder: on the card with 7 GB free, though the files add up to 8.5 GB.
    expect(imageFit(card(7), "checkpoint", "z-image-turbo", 3.85e9)).toBe("gpu");
    expect(imageFit(card(4), "checkpoint", "z-image-turbo", 3.85e9)).toBe("partly");
  });
});

describe("more families of several files", () => {
  it("finds Qwen-Image, its edit models, FLUX.2 Klein and Chroma by Civitai base or repo", () => {
    expect(severalFilesOf("Qwen")?.recipe).toBe("qwen-image");
    expect(severalFilesOf("Flux.2 Klein 9B")?.recipe).toBe("flux2-klein-9b");
    expect(severalFilesOf("Chroma")?.recipe).toBe("chroma");
    expect(severalFilesOf("Qwen", "Qwen-Image-Edit 2511 FP8")?.recipe).toBe("qwen-image-edit-2511");
    expect(severalFilesOf("Qwen", "Qwen Image Edit - Remix v1.0")?.recipe).toBe("qwen-image-edit");
    expect(severalFilesOf("Qwen 2.1", "Qwen Image 2.1 v2.1 Turbo")?.recipe).toBe("qwen-image-21-turbo");
    const edit = familyOfRepo("unsloth/Qwen-Image-Edit-2511-GGUF", ["Qwen/Qwen-Image-Edit-2511"], []);
    expect(edit && "several" in edit ? [edit.several.recipe, edit.several.edit] : null).toEqual(["qwen-image-edit-2511", true]);
  });
});

describe("safetensors of models of several files", () => {
  it("takes whole models from the top or a diffusion_models folder, and the variant its name says", () => {
    const files = [
      { path: "flux1-dev.safetensors", size: 23.8e9 }, { path: "ae.safetensors", size: 0.34e9 },
      { path: "transformer/diffusion_pytorch_model-00001-of-00003.safetensors", size: 9.9e9 },
      { path: "split_files/diffusion_models/flux-2-klein-base-4b.safetensors", size: 7.7e9 },
      { path: "split_files/text_encoders/qwen_3_4b.safetensors", size: 8e9 },
      { path: "diffusion_models/qwen_image_2.1_int8_convrot.safetensors", size: 7.2e9 },
    ];
    expect(repoImageChoices(files, false).map((c) => c.id)).toEqual(["flux1-dev.safetensors", "flux-2-klein-base-4b.safetensors"]);
    expect(variantNamed(severalFilesOf("Flux.2 Klein 4B")!, "flux-2-klein-base-4b.safetensors").recipe).toBe("flux2-klein-base-4b");
    expect(variantNamed(severalFilesOf("Flux.2 Klein 4B-base")!, "flux-2-klein-4b.safetensors").recipe).toBe("flux2-klein-4b");
    expect(variantNamed(severalFilesOf("Qwen 2.1")!, "qwen_image_2.1_turbo_bf16.safetensors").recipe).toBe("qwen-image-21-turbo");
  });
});
