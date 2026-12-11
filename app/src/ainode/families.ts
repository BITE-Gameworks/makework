// Sampling settings per model family, from the makers' Hugging Face model cards, for what a model doesn't say itself:
// GGUF conversions often ship no generation_config.json and no settings in their header, and their base model isn't
// always named. The first family that matches wins, so the more specific ones come first. A family whose card gives
// no settings is listed with none, so it doesn't fall into another family's.
import type { SamplingDefaults } from "./huggingface";

interface Family { name: string; match: RegExp; sampling: SamplingDefaults }

// Qwen and DeepSeek in thinking mode, their default.
export const families: Family[] = [
  { name: "Qwen4", match: /qwen-?4/, sampling: { temperature: 1, topP: 0.95, topK: 20, minP: 0 } },
  { name: "Qwen3 Coder", match: /qwen3.*coder/, sampling: {} },
  { name: "Qwen3.5 and later", match: /qwen3\.[5-9]/, sampling: { temperature: 1, topP: 0.95, topK: 20, minP: 0 } },
  { name: "Qwen3 Instruct 2507", match: /qwen3-.*instruct-2507/, sampling: { temperature: 0.7, topP: 0.8, topK: 20, minP: 0 } },
  { name: "Qwen3", match: /qwen3(?![.\d])/, sampling: { temperature: 0.6, topP: 0.95, topK: 20, minP: 0 } },
  { name: "Gemma 4", match: /gemma-?4/, sampling: { temperature: 1, topP: 0.95, topK: 64 } },
  { name: "Gemma 3", match: /gemma-?3/, sampling: { temperature: 1, topP: 0.95, topK: 64, minP: 0 } },
  { name: "DeepSeek V4", match: /deepseek-v4/, sampling: { temperature: 1, topP: 0.95 } },
  // Its card: 0.7 with reasoning, 0 to 0.7 without; its examples use 0.1 for tool calls, which is what agents do.
  { name: "Mistral Small 4", match: /mistral-small-4/, sampling: { temperature: 0.1 } },
];

// The family of a model, by its repository, its base model or the name in its GGUF header.
export function familyOf(...names: (string | null | undefined)[]): Family | null {
  const text = names.filter(Boolean).join(" ").toLowerCase().replace(/[\s_]+/g, "-");
  return families.find((f) => f.match.test(text)) ?? null;
}

// Each setting from the first layer that has it (the model's generation_config.json, then its GGUF header), else from
// its family.
export function samplingFor(layers: (SamplingDefaults | null | undefined)[], ...names: (string | null | undefined)[]): SamplingDefaults {
  const merged: SamplingDefaults = {};
  for (const layer of [...layers, familyOf(...names)?.sampling])
    for (const [key, value] of Object.entries(layer ?? {}) as [keyof SamplingDefaults, number | undefined][])
      if (value !== undefined && merged[key] === undefined) merged[key] = value;
  return merged;
}
