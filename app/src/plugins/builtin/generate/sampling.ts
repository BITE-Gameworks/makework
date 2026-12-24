// How an image or video model samples with LoRAs, and what a generation is doing, in words.
import type { ImageModelInfo, ImageProgress } from "../../../core/imageGen";

// What of a model, for pictures or videos, decides how LoRAs go with it.
export type SampledModel = Pick<ImageModelInfo, "family" | "version" | "edit" | "steps" | "cfg">;
// The steps and CFG used when none are set: those of a LoRA in use that speeds the model up, else the model's.
export function ownSampling(model: SampledModel | undefined, loras: (SampledModel | undefined)[]): { steps?: number; cfg?: number; fromLora: boolean } {
  const fast = loras.find((l) => l?.steps !== undefined && l.family === model?.family);
  return { steps: (fast ?? model)?.steps, cfg: (fast ?? model)?.cfg, fromLora: !!fast };
}
// Whether a LoRA was made for another version than `model`, where that matters: those that speed one up, and edit models.
export const otherVersion = (lora: SampledModel | undefined, model: SampledModel | undefined) =>
  !!lora?.version && !!model?.version && lora.family === model.family && lora.version !== model.version && (lora.steps !== undefined || !!model.edit);

const stages: Record<string, string> = {
  queued: "Waiting its turn", loading: "Loading the model", conditioning: "Reading the prompt", vae_encode: "Reading the picture",
  sampling: "Making the picture", vae_decode: "Finishing the picture", making: "Making the picture",
};
export const stageText = (p: ImageProgress, what: "picture" | "video" | "sound" = "picture") => stages[p.stage]?.replace(/(Making|Finishing) the picture/, `$1 the ${what}`) ?? "Working";
// The progress of job `index` of `jobs` run one after another, as part of them all.
export const progressOfJobs = (p: ImageProgress, index: number, jobs: number): ImageProgress =>
  ({ ...p, share: p.share === null && !index ? null : (index + (p.share ?? 0)) / jobs });

export const progressText = (p: ImageProgress | null) => (p?.share == null ? "" : ` (${Math.round(p.share * 100)}%)`);
