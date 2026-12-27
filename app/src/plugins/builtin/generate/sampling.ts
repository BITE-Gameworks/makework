// How an image or video model samples with LoRAs, and what a generation is doing, in words.
import type { ImageLora, ImageModelInfo, ImageProgress } from "../../../core/imageGen";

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
// The progress of several jobs as one, from the share each has done; unknown until one has started.
export const progressOfJobs = (p: ImageProgress, shares: number[]): ImageProgress =>
  ({ ...p, share: shares.some(Boolean) ? shares.reduce((a, b) => a + b, 0) / shares.length : null });

export const progressText = (p: ImageProgress | null) => (p?.share == null ? "" : ` (${Math.round(p.share * 100)}%)`);

function lorasOf(value: unknown, listedBy: string): ImageLora[] {
  const text = String(value ?? "").trim();
  if (!text) return [];
  const format = `loras must be a JSON list like [{"model":"id from ${listedBy}","weight":0.8}].`;
  let list: unknown;
  try {
    list = JSON.parse(text);
  } catch {
    throw new Error(format);
  }
  if (!Array.isArray(list)) throw new Error(format);
  return list.map((item) => {
    if (typeof item?.model !== "string" || !item.model.trim()) throw new Error(format);
    const weight = item.weight === undefined ? 1 : item.weight;
    if (!Number.isFinite(weight) || weight < -2 || weight > 2) throw new Error("Each LoRA weight must be a number from -2 to 2.");
    return { model: item.model.trim(), weight };
  });
}

// The LoRAs, steps and CFG an agent asked for. `listedBy`: the tool that lists the models.
export function sampledWith(args: Record<string, string | number>, models: ImageModelInfo[], model: SampledModel | undefined, listedBy: string) {
  const loras = lorasOf(args.loras, listedBy);
  const info = loras.map((l) => {
    const found = models.find((m) => m.kind === "lora" && m.id === l.model);
    if (!found) throw new Error(`No LoRA "${l.model}". Use ${listedBy} to list the LoRAs.`);
    if (!model?.family || found.family !== model.family)
      throw new Error(`LoRA "${l.model}" needs a model of the same family (${found.family ?? "unknown"}). Check ${listedBy}.`);
    return found;
  });
  const own = ownSampling(model, info);
  return {
    loras: loras.length ? loras : undefined,
    steps: Number(args.steps) > 0 ? Math.round(Number(args.steps)) : own.fromLora ? own.steps : undefined,
    cfgScale: Number(args.cfg) > 0 ? Number(args.cfg) : own.fromLora ? own.cfg : undefined,
  };
}
