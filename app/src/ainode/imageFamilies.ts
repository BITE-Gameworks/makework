// Image models of several files (docs/ai.md, Image models): a diffusion model with text encoders and a VAE beside it,
// each in a slot of a stable-diffusion.cpp recipe. The diffusion model comes from Civitai or Hugging Face; the other
// files are known ones, downloaded with the first model that needs them and shared by the models that use them.
import type { VideoSpec } from "../core/videoSpec";
import { fitOf, type Hardware } from "./hardware";

// Base models that run as one checkpoint file, by family; LoRAs go with checkpoints of the same family. `origins` are
// the Hugging Face repos of the originals (and of the best-known bases made from them), as other repos name them in
// `base_model`; `tag` is the tag Hugging Face repos of the family carry.
export interface OneFile { family: string; recipe: string; bases: string[]; origins: string[]; tag?: string }
export const oneFile: OneFile[] = [
  { family: "sd1", recipe: "sd1-checkpoint", bases: ["SD 1.5", "SD 1.4", "SD 1.5 LCM", "SD 1.5 Hyper"],
    origins: ["stable-diffusion-v1-5/stable-diffusion-v1-5", "runwayml/stable-diffusion-v1-5", "CompVis/stable-diffusion-v1-4", "CompVis/stable-diffusion-v1-5"] },
  { family: "sd2", recipe: "sd2-768-checkpoint", bases: ["SD 2.1", "SD 2.0", "SD 2.0 768", "SD 2.1 768"],
    origins: ["stabilityai/stable-diffusion-2-1", "stabilityai/stable-diffusion-2"] },
  { family: "sdxl", recipe: "sdxl-checkpoint", bases: ["SDXL 1.0", "SDXL 0.9", "SDXL 1.0 LCM", "SDXL Lightning", "SDXL Hyper", "Pony", "Illustrious", "NoobAI"],
    origins: ["stabilityai/stable-diffusion-xl-base-1.0", "OnomaAIResearch/Illustrious-xl-early-release-v0", "OnomaAIResearch/Illustrious-XL-v1.0",
      "OnomaAIResearch/Illustrious-XL-v1.1", "OnomaAIResearch/Illustrious-XL-v2.0", "Laxhar/noobai-XL-1.0", "Laxhar/noobai-XL-1.1",
      "cagliostrolab/animagine-xl-3.1", "cagliostrolab/animagine-xl-4.0"], tag: "stable-diffusion-xl" },
  { family: "sdxl", recipe: "sdxl-turbo", bases: ["SDXL Turbo"], origins: ["stabilityai/sdxl-turbo"] },
];

// The family of a Hugging Face repo of image models: one it was made from (`baseModels`, or the repo itself), else
// the family its tags name, else for Qwen-Image's architecture the one its name says.
export function familyOfRepo(repo: string, baseModels: string[], tags: string[], architecture: string | null = null): { one: OneFile } | { several: SeveralFiles } | null {
  const named = [repo, ...baseModels];
  const several = severalFiles.find((f) => f.origins.some((o) => named.includes(o)));
  if (several) return { several };
  const one = oneFile.find((f) => f.origins.some((o) => named.includes(o))) ?? oneFile.find((f) => f.tag && tags.includes(f.tag));
  if (one) return { one };
  const qwen = architecture === "qwen_image" ? severalFilesOf(/qwen[-_ ]?image[-_ ]?2\.1/i.test(named.join(" ")) ? "Qwen 2.1" : "Qwen", named.join(" ")) : null;
  return qwen ? { several: qwen } : null;
}

// A file for a slot, from Hugging Face, checked against its SHA-256.
export interface PartFile { repo: string; file: string; size: number; sha256: string }
// The best file first; the first whose size fits on the graphics card is taken, else the last.
export interface Part { slot: string; folder: "text_encoders" | "vae"; options: PartFile[] }

export interface SeveralFiles {
  // Models of one family share LoRAs and sizes.
  family: string;
  recipe: string;
  // The slot the downloaded model goes in.
  main: "model" | "diffusion_model";
  // Changes a picture it is given as a reference image, by instruction, instead of starting from its noise.
  edit?: boolean;
  // Taken over the others of its base when the model's name matches, as Civitai files several models under one base.
  named?: RegExp;
  // Civitai's base model names.
  bases: string[];
  // The Hugging Face repositories of the original model, as other repos name it in `base_model`.
  origins: string[];
  parts: Part[];
  // It makes videos, not pictures.
  video?: VideoSpec;
}

const clipL: PartFile = { repo: "comfyanonymous/flux_text_encoders", file: "clip_l.safetensors", size: 246144152, sha256: "660c6f5b1abae9dc498ac2d21e1347d2abdb0cf6c0c0c8576cd796491d9a6cdd" };
const clipG: PartFile = { repo: "Comfy-Org/stable-diffusion-3.5", file: "text_encoders/clip_g.safetensors", size: 1389382176, sha256: "ec310df2af79c318e24d20511b601a591ca8cd4f1fce1d8dff822a356bcdb1f4" };
const t5xxl: PartFile[] = [
  { repo: "comfyanonymous/flux_text_encoders", file: "t5xxl_fp16.safetensors", size: 9787841024, sha256: "6e480b09fae049a72d2a8c5fbccb8d3e92febeb233bbe9dfe7256958a9167635" },
  { repo: "city96/t5-v1_1-xxl-encoder-gguf", file: "t5-v1_1-xxl-encoder-Q8_0.gguf", size: 5061584064, sha256: "9ec60f6028534b7fe5af439fcb535d75a68592a9ca3fcdeb175ef89e3ee99825" },
  { repo: "city96/t5-v1_1-xxl-encoder-gguf", file: "t5-v1_1-xxl-encoder-Q4_K_M.gguf", size: 2896123072, sha256: "6be2b0b7e2de7cf2919340c88cb802a103a997ce46c53131cec91958c1db1af4" },
];
// FLUX.1's VAE, from an open copy (Black Forest Labs' own needs their terms accepted).
const fluxVae: PartFile = { repo: "Comfy-Org/Z-Image-Turbo", file: "split_files/vae/ae.safetensors", size: 335304388, sha256: "afc8e28272cd15db3919bacdb6918ce9c1ed22e96cb12c4d5ed0fba823529e38" };
const qwen3x4b: PartFile[] = [
  { repo: "unsloth/Qwen3-4B-Instruct-2507-GGUF", file: "Qwen3-4B-Instruct-2507-Q8_0.gguf", size: 4280405600, sha256: "391c1e410fd9f4cf2de2b510273b56a84c19ce18f4fa3bfb3774031dac4ef068" },
  { repo: "unsloth/Qwen3-4B-Instruct-2507-GGUF", file: "Qwen3-4B-Instruct-2507-Q4_K_M.gguf", size: 2497281120, sha256: "3605803b982cb64aead44f6c1b2ae36e3acdb41d8e46c8a94c6533bc4c67e597" },
];
const minimaxEncoder: PartFile[] = [
  { repo: "unsloth/MiniMax-H3-GGUF", file: "qwen3vl_32b_minimax_h3-Q4_K_M.gguf", size: 18218065024, sha256: "11e6efe70a57ce7f4838c47bdbd1a1c4b8ce10e2b7747f1b065990b70f4b05fc" },
  { repo: "unsloth/MiniMax-H3-GGUF", file: "qwen3vl_32b_minimax_h3-Q2_K_M.gguf", size: 13102161024, sha256: "a8ccadccd57ef34c838ffb8a7da8368bb554721b2760274a1d3b0df63960b997" },
];
const minimaxVae: PartFile = { repo: "MiniMaxAI/MiniMax-H3-Image", file: "vae/diffusion_pytorch_model.safetensors", size: 2336964672, sha256: "a7c8bb1e181865e7cf87c29d3d6bc728d944ce4862b92d0e1cbdcc36b3b180b2" };

const minimaxVideoVae: PartFile = { repo: "Comfy-Org/MiniMax-H3", file: "vae/minimax_h3_video_vae_fp16.safetensors", size: 5207808496, sha256: "7c1f131492e7eddacaac9069a61b81bdd39de5cc96561e677c5eab1cdce5e522" };
const minimaxAudioVae: PartFile = { repo: "Comfy-Org/MiniMax-H3", file: "vae/minimax_h3_audio_vae_fp32.safetensors", size: 605254808, sha256: "8e505d95dd1561d47abd43d4238fd40d9bb1ae9e147ed0a4cba778d76ae4db48" };

const qwen25vl: PartFile[] = [
  { repo: "mradermacher/Qwen2.5-VL-7B-Instruct-GGUF", file: "Qwen2.5-VL-7B-Instruct.Q8_0.gguf", size: 8098524160, sha256: "577bfb3e41f93f00414e594c56a38bbe91207b3b636ab7faf343e34a20aa73ca" },
  { repo: "mradermacher/Qwen2.5-VL-7B-Instruct-GGUF", file: "Qwen2.5-VL-7B-Instruct.Q4_K_M.gguf", size: 4683072512, sha256: "0f00a930ba3108b6861ddadf74d8ebbd82e257c63eba728e62c3e8970f5eed94" },
];
const qwen25vlVision: PartFile = { repo: "mradermacher/Qwen2.5-VL-7B-Instruct-GGUF", file: "Qwen2.5-VL-7B-Instruct.mmproj-f16.gguf", size: 1354162912, sha256: "2f9b49529bf463c165223e21f10320655a74da61bb64bf7b9fa8b3892cc46926" };
const qwenImageVae: PartFile = { repo: "Comfy-Org/Qwen-Image", file: "split_files/vae/qwen_image_vae.safetensors", size: 253806246, sha256: "a70580f0213e67967ee9c95f05bb400e8fb08307e017a924bf3441223e023d1f" };
const qwen3vl8b: PartFile[] = [
  { repo: "Qwen/Qwen3-VL-8B-Instruct-GGUF", file: "Qwen3VL-8B-Instruct-Q8_0.gguf", size: 8709519456, sha256: "0d264b3941185d00a74f75c4245521dae088ff1efc90ab8d1754e83f5844adb0" },
  { repo: "Qwen/Qwen3-VL-8B-Instruct-GGUF", file: "Qwen3VL-8B-Instruct-Q4_K_M.gguf", size: 5027784800, sha256: "67d1659bfe71b89d50b45a4ad1a9e5b997e5bb16ce5da66a6a6167abd569e9e2" },
];
const qwenImage21Vae: PartFile = { repo: "Comfy-Org/Qwen-Image-2.1", file: "vae/qwen_image_2.1_vae_bf16.safetensors", size: 675509688, sha256: "bb21f7473051e1ac368515dd3f2e15cd44d7a11748ee8823e1ddca3e4876b7c9" };
const qwen3x4bBase: PartFile[] = [
  { repo: "unsloth/Qwen3-4B-GGUF", file: "Qwen3-4B-Q8_0.gguf", size: 4280405792, sha256: "eed555233267a33c7e8ee31682762cc7751b3f6d224039086e0e846f05fffa5d" },
  { repo: "unsloth/Qwen3-4B-GGUF", file: "Qwen3-4B-Q4_K_M.gguf", size: 2497281312, sha256: "f6f851777709861056efcdad3af01da38b31223a3ba26e61a4f8bf3a2195813a" },
];
const qwen3x8b: PartFile[] = [
  { repo: "unsloth/Qwen3-8B-GGUF", file: "Qwen3-8B-Q8_0.gguf", size: 8709519168, sha256: "0cfbf745760f07a76ddeb358dd025a27f2e11d1ca9c9a4169a373d52990fe86e" },
  { repo: "unsloth/Qwen3-8B-GGUF", file: "Qwen3-8B-Q4_K_M.gguf", size: 5027784512, sha256: "120307ba529eb2439d6c430d94104dabd578497bc7bfe7e322b5d9933b449bd4" },
];
// FLUX.2's VAE, from an open copy of Black Forest Labs' (the same file).
const flux2Vae: PartFile = { repo: "unsloth/FLUX.2-VAE", file: "split_files/vae/flux2-vae.safetensors", size: 336213556, sha256: "d64f3a68e1cc4f9f4e29b6e0da38a0204fe9a49f2d4053f0ec1fa1ca02f9c4b5" };

const qwenImageParts: Part[] = [{ slot: "llm", folder: "text_encoders", options: qwen25vl }, { slot: "vae", folder: "vae", options: [qwenImageVae] }];
const qwenEditParts: Part[] = [...qwenImageParts, { slot: "llm_vision", folder: "text_encoders", options: [qwen25vlVision] }];
const qwen21Parts: Part[] = [{ slot: "llm", folder: "text_encoders", options: qwen3vl8b }, { slot: "vae", folder: "vae", options: [qwenImage21Vae] }];
const zImageParts: Part[] = [{ slot: "llm", folder: "text_encoders", options: qwen3x4b }, { slot: "vae", folder: "vae", options: [fluxVae] }];
const klein4bParts: Part[] = [{ slot: "llm", folder: "text_encoders", options: qwen3x4bBase }, { slot: "vae", folder: "vae", options: [flux2Vae] }];
const klein9bParts: Part[] = [{ slot: "llm", folder: "text_encoders", options: qwen3x8b }, { slot: "vae", folder: "vae", options: [flux2Vae] }];

const minimaxVideoParts: Part[] = [
  { slot: "llm", folder: "text_encoders", options: minimaxEncoder },
  { slot: "vae", folder: "vae", options: [minimaxVideoVae] },
  { slot: "audio_vae", folder: "vae", options: [minimaxAudioVae] },
];
const minimaxVideo: VideoSpec = {
  inputs: ["first", "last"], continues: true, sound: true, fps: 24, frameStep: 17, frameOffset: 5, seconds: 5, mostSeconds: 15, sizeStep: 32, mostReferences: 0,
  terms: {
    text: "MiniMax's license doesn't cover the EU, the UK, South Korea and the USA: using MiniMax H3 or its videos there needs their permission.",
    url: "https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/LICENSE",
  },
};
const minimaxReferences: VideoSpec = { ...minimaxVideo, inputs: ["references"], continues: false, mostReferences: 4 };

const fluxParts: Part[] = [
  { slot: "clip_l", folder: "text_encoders", options: [clipL] },
  { slot: "t5xxl", folder: "text_encoders", options: t5xxl },
  { slot: "vae", folder: "vae", options: [fluxVae] },
];
const sd35Parts: Part[] = [
  { slot: "clip_l", folder: "text_encoders", options: [clipL] },
  { slot: "clip_g", folder: "text_encoders", options: [clipG] },
  { slot: "t5xxl", folder: "text_encoders", options: t5xxl },
];

export const severalFiles: SeveralFiles[] = [
  { family: "flux1", recipe: "flux1-dev", main: "diffusion_model", bases: ["Flux.1 D", "Flux.1 Krea"], origins: ["black-forest-labs/FLUX.1-dev", "black-forest-labs/FLUX.1-Krea-dev"], parts: fluxParts },
  { family: "flux1", recipe: "flux1-schnell", main: "diffusion_model", bases: ["Flux.1 S"], origins: ["black-forest-labs/FLUX.1-schnell"], parts: fluxParts },
  { family: "sd35-large", recipe: "sd35-large", main: "model", bases: ["SD 3.5 Large", "SD 3.5 Large Turbo", "SD 3.5"], origins: ["stabilityai/stable-diffusion-3.5-large", "stabilityai/stable-diffusion-3.5-large-turbo"], parts: sd35Parts },
  { family: "sd35-medium", recipe: "sd35-medium", main: "model", bases: ["SD 3.5 Medium"], origins: ["stabilityai/stable-diffusion-3.5-medium"], parts: sd35Parts },
  { family: "z-image-turbo", recipe: "z-image-turbo", main: "diffusion_model", bases: ["ZImageTurbo"], origins: ["Tongyi-MAI/Z-Image-Turbo"], parts: zImageParts },
  { family: "z-image", recipe: "z-image", main: "diffusion_model", bases: ["ZImageBase"], origins: ["Tongyi-MAI/Z-Image"], parts: zImageParts },
  { family: "qwen-image", recipe: "qwen-image", main: "diffusion_model", bases: ["Qwen", "Qwen 2"], origins: ["Qwen/Qwen-Image", "Qwen/Qwen-Image-2512"], parts: qwenImageParts },
  { family: "qwen-image-edit", recipe: "qwen-image-edit", main: "diffusion_model", edit: true, bases: ["Qwen"], named: /edit/i, origins: ["Qwen/Qwen-Image-Edit"], parts: qwenEditParts },
  { family: "qwen-image-edit", recipe: "qwen-image-edit-2509", main: "diffusion_model", edit: true, bases: ["Qwen"], named: /edit.*2509/i, origins: ["Qwen/Qwen-Image-Edit-2509", "FireRedTeam/FireRed-Image-Edit-1.1"], parts: qwenEditParts },
  { family: "qwen-image-edit", recipe: "qwen-image-edit-2511", main: "diffusion_model", edit: true, bases: ["Qwen"], named: /edit.*2511/i, origins: ["Qwen/Qwen-Image-Edit-2511"], parts: qwenEditParts },
  { family: "qwen-image-21", recipe: "qwen-image-21", main: "diffusion_model", bases: ["Qwen 2.1"], origins: ["Qwen/Qwen-Image-2.1"], parts: qwen21Parts },
  { family: "qwen-image-21", recipe: "qwen-image-21-turbo", main: "diffusion_model", bases: ["Qwen 2.1"], named: /turbo/i, origins: ["Qwen/Qwen-Image-2.1-Turbo"], parts: qwen21Parts },
  { family: "flux2-klein-4b", recipe: "flux2-klein-4b", main: "diffusion_model", bases: ["Flux.2 Klein 4B"], origins: ["black-forest-labs/FLUX.2-klein-4B"], parts: klein4bParts },
  { family: "flux2-klein-4b", recipe: "flux2-klein-base-4b", main: "diffusion_model", bases: ["Flux.2 Klein 4B-base"], named: /base/i, origins: ["black-forest-labs/FLUX.2-klein-base-4B"], parts: klein4bParts },
  { family: "flux2-klein-9b", recipe: "flux2-klein-9b", main: "diffusion_model", bases: ["Flux.2 Klein 9B"], origins: ["black-forest-labs/FLUX.2-klein-9B"], parts: klein9bParts },
  { family: "flux2-klein-9b", recipe: "flux2-klein-base-9b", main: "diffusion_model", bases: ["Flux.2 Klein 9B-base"], named: /base/i, origins: ["black-forest-labs/FLUX.2-klein-base-9B"], parts: klein9bParts },
  { family: "chroma", recipe: "chroma", main: "diffusion_model", bases: ["Chroma"], origins: ["lodestones/Chroma", "lodestones/Chroma1-HD", "lodestones/Chroma1-Base"],
    parts: [{ slot: "t5xxl", folder: "text_encoders", options: t5xxl }, { slot: "vae", folder: "vae", options: [fluxVae] }] },
  { family: "minimax-h3-image", recipe: "minimax-h3-image", main: "diffusion_model", bases: ["MiniMax H3 Image"], origins: ["MiniMaxAI/MiniMax-H3-Image"],
    parts: [{ slot: "llm", folder: "text_encoders", options: minimaxEncoder }, { slot: "vae", folder: "vae", options: [minimaxVae] }] },
  // HyperFlow is MiniMax H3 made to run in six steps; its repos name both as what they were made from.
  { family: "minimax-h3", recipe: "hyperflow-h3-flash-fl2va", main: "diffusion_model", bases: ["MiniMax H3"], named: /hyperflow/i, origins: ["VideoRebirthAI/hyperflow-h3-flash"],
    parts: minimaxVideoParts, video: { ...minimaxVideo, fixedSteps: true } },
  { family: "minimax-h3", recipe: "hyperflow-h3-flash-ref2va", main: "diffusion_model", bases: ["MiniMax H3"], named: /hyperflow.*ref2v|ref2v.*hyperflow/i, origins: [],
    parts: minimaxVideoParts, video: { ...minimaxReferences, fixedSteps: true } },
  { family: "minimax-h3", recipe: "minimax-h3-fl2va", main: "diffusion_model", bases: ["MiniMax H3"], origins: ["MiniMaxAI/MiniMax-H3"], parts: minimaxVideoParts, video: minimaxVideo },
  { family: "minimax-h3", recipe: "minimax-h3-ref2va", main: "diffusion_model", bases: ["MiniMax H3"], named: /ref2v/i, origins: [], parts: minimaxVideoParts, video: minimaxReferences },
];
export const makesVideos = (family: string | null) => severalFiles.some((f) => f.video && f.family === family);

// Of the families of a base, the most specific whose `named` matches the model's name, else the one without.
export function severalFilesOf(baseModel: string, name = ""): SeveralFiles | null {
  const ofBase = severalFiles.filter((f) => f.bases.includes(baseModel));
  const named = ofBase.filter((f) => f.named?.test(name)).toSorted((a, b) => b.named!.source.length - a.named!.source.length);
  return named[0] ?? ofBase.find((f) => !f.named) ?? ofBase[0] ?? null;
}
// Every base model name Civitai gives models of a family.
export const basesOfFamily = (family: string) => [...new Set([...oneFile, ...severalFiles].filter((f) => f.family === family).flatMap((f) => f.bases))];

export const severalFilesByRecipe = (recipe: string) => severalFiles.find((f) => f.recipe === recipe) ?? null;

export function partFile(hardware: Hardware, part: Part): PartFile {
  return part.options.find((o) => fitOf(hardware, o.size, 0) === "gpu") ?? part.options.at(-1)!;
}

// Where a part's file is kept, inside <data>/models/image: by its repo, so models share it.
export const partPath = (part: Part, file: PartFile) => `${part.folder}/${file.repo.replace("/", "--")}/${file.file.split("/").pop()}`;

// The files that would come with a model of `family` here, with their total size.
export function partsFor(hardware: Hardware, family: SeveralFiles): { slot: string; folder: Part["folder"]; path: string; file: PartFile }[] {
  return family.parts.map((part) => {
    const file = partFile(hardware, part);
    return { slot: part.slot, folder: part.folder, path: partPath(part, file), file };
  });
}

// Text encoders, vision projectors and VAEs kept beside the model in its repo.
const partOfModel = /mmproj|text[-_]?encoder|(^|\/)(vae|clip)|t5[-_]?xxl|umt5|qwen[-_\d.]*vl|qwen_?3?[-_]\d+b/i;

// The ways to download a model from a Hugging Face repo's files: a GGUF in one file, and (for families of one file) a
// checkpoint in one safetensors file at the top of the repo; diffusers' folders of parts don't load.
export function repoImageChoices(files: { path: string; size: number }[], oneFileFamily: boolean): { id: string; path: string; size: number }[] {
  const ggufs = files.filter((f) => /\.gguf$/i.test(f.path) && !partOfModel.test(f.path) && !/-\d{5}-of-\d{5}\.gguf$/i.test(f.path));
  const quant = (path: string) => /[-_.]((?:I?Q\d[A-Z0-9_]*|BF16|F16|F32))\.gguf$/i.exec(path)?.[1]?.toUpperCase();
  const fromGguf = ggufs.map((f) => ({ id: quant(f.path) ?? f.path.split("/").pop()!.replace(/\.gguf$/i, ""), path: f.path, size: f.size }));
  // A whole model in one safetensors file: at the top of the repo, or for a model of several files in a
  // diffusion_models folder (as ComfyUI's repos keep them); not diffusers' folders or files split in pieces.
  const whole = (f: { path: string; size: number }) => /\.safetensors$/i.test(f.path) && f.size > 1e9 && !/diffusion_pytorch_model|-\d{5}-of-\d{5}\./.test(f.path)
    && loadableFormat("SafeTensor", undefined, f.path)
    && (!f.path.includes("/") || (!oneFileFamily && /(^|\/)diffusion_models\/[^/]+$/.test(f.path)));
  const checkpoints = files.filter(whole).map((f) => ({ id: f.path.split("/").pop()!, path: f.path, size: f.size }));
  const seen = new Set<string>();
  return [...checkpoints, ...fromGguf].filter((c) => !seen.has(c.id) && seen.add(c.id));
}

// The ways to download a video model: its repos hold variants side by side (from frames, from references), so each says
// which it is ("Q6_K ref2va"), and a second file of the same quantization and variant goes by its name.
export function repoVideoChoices(files: { path: string; size: number }[]): { id: string; path: string; size: number }[] {
  const seen = new Set<string>();
  return files.flatMap((f) => repoImageChoices([f], false)).map((c) => {
    const variant = /(?:fl|ref|[ti]|ti)2va?(?![a-z])/i.exec(c.path.split("/").pop()!)?.[0].toLowerCase();
    const id = variant && !c.id.endsWith(".safetensors") ? `${c.id} ${variant}` : c.id;
    const own = seen.has(id) ? c.path.split("/").pop()!.replace(/\.gguf$/i, "") : id;
    seen.add(own);
    return { ...c, id: own };
  });
}

// Formats stable-diffusion.cpp loads: GGUF, and safetensors in 32, 16 or 8 bits (not NF4, int8 or int4 packings).
export function loadableFormat(format: string | undefined, fp: string | undefined, name: string): boolean {
  if (format === "GGUF" || /\.gguf$/i.test(name)) return true;
  if (format !== "SafeTensor" && !/\.safetensors$/i.test(name)) return false;
  if (/nf4|int4|int8|fp4|gptq|awq|convrot|w4a/i.test(name)) return false;
  return !fp || ["fp32", "fp16", "bf16", "fp8"].includes(fp);
}

// The steps and CFG sd-server's recipes take when a job leaves them out (`GET /sdcpp/v1/recipes`), to show them.
const recipeDefaults: Record<string, { steps: number; cfg: number }> = {
  "sd1-checkpoint": { steps: 20, cfg: 7.5 }, "sd2-768-checkpoint": { steps: 20, cfg: 7.5 }, "sdxl-checkpoint": { steps: 20, cfg: 5 },
  "sdxl-turbo": { steps: 1, cfg: 1 }, "sd35-large": { steps: 20, cfg: 3.5 }, "sd35-medium": { steps: 20, cfg: 4.5 },
  "flux1-dev": { steps: 20, cfg: 1 }, "flux1-schnell": { steps: 4, cfg: 1 }, "flux2-klein-4b": { steps: 4, cfg: 1 }, "flux2-klein-9b": { steps: 4, cfg: 1 },
  "flux2-klein-base-4b": { steps: 20, cfg: 4 }, "flux2-klein-base-9b": { steps: 20, cfg: 4 }, chroma: { steps: 20, cfg: 3 },
  "z-image": { steps: 20, cfg: 4 }, "z-image-turbo": { steps: 9, cfg: 1 }, "minimax-h3-image": { steps: 6, cfg: 1 },
  "qwen-image": { steps: 20, cfg: 4 }, "qwen-image-edit": { steps: 20, cfg: 4 }, "qwen-image-edit-2509": { steps: 20, cfg: 4 },
  "qwen-image-edit-2511": { steps: 20, cfg: 4 }, "qwen-image-21": { steps: 20, cfg: 1 }, "qwen-image-21-turbo": { steps: 8, cfg: 1 },
  "minimax-h3-fl2va": { steps: 20, cfg: 1 }, "minimax-h3-ref2va": { steps: 20, cfg: 1 }, "hyperflow-h3-flash-fl2va": { steps: 6, cfg: 1 }, "hyperflow-h3-flash-ref2va": { steps: 6, cfg: 1 },
};
// Models with a speed-up LoRA merged in ("Lightning 8steps", "Rapid") take few steps, and no CFG.
const fewSteps = /(?<!\d)(\d{1,2})[-_ ]?steps?(?![a-z])/i;
export function speedUpOf(name: string): { steps: number; cfg: number } | null {
  const steps = Number(fewSteps.exec(name)?.[1]) || 0;
  return steps || /lightning|rapid/i.test(name) ? { steps: steps || 4, cfg: 1 } : null;
}
export const recipeDefaultsOf = (recipe: string | null, name = "") => (recipe ? speedUpOf(name) ?? recipeDefaults[recipe] ?? null : null);

// The LoRAs in a Hugging Face repo's files. Such repos often hold the model with the LoRA merged in too, whole or in
// pieces, and what training left.
export function repoLoraChoices(files: { path: string; size: number }[]): { id: string; path: string; size: number }[] {
  const loras = files.filter((f) => /\.safetensors$/i.test(f.path) && f.size > 1e5 && f.size < 4e9
    && !/_split\/|(^|\/)(non_)?block(_\d+)?\.|-\d{5}-of-\d{5}\.|diffusion_pytorch_model|(^|\/)(vae|text_encoder|transformer|unet)\/|checkpoint-\d+\//i.test(f.path));
  const names = loras.map((f) => f.path.split("/").pop()!);
  return loras.map((f, i) => ({ id: names.indexOf(names[i]!) === names.lastIndexOf(names[i]!) ? names[i]! : f.path, path: f.path, size: f.size }));
}

// The version of its base a LoRA's file name says ("Qwen-Image-Edit-2509-Lightning"), else the one its repo was made for.
export function loraFamily(found: SeveralFiles, path: string): SeveralFiles {
  const named = severalFilesOf(found.bases[0]!, path);
  return named?.named?.test(path) && named.named.source.length >= (found.named?.source.length ?? 0) ? named : found;
}

// Of a family's recipes, the one a file is for by its name (Turbo, Base), else `found`.
export function variantNamed(found: SeveralFiles, name: string): SeveralFiles {
  const named = severalFiles.filter((f) => f.family === found.family && f.named?.test(name))
    .toSorted((a, b) => b.named!.source.length - a.named!.source.length);
  // A name that says less than what the repo was made from ("Edit" for a 2511 finetune) changes nothing.
  if (named[0] && found.named && named[0].named!.source.length < found.named.source.length) return found;
  return named[0] ?? (found.named && !found.named.test(name) ? severalFiles.find((f) => f.family === found.family && !f.named) ?? found : found);
}
