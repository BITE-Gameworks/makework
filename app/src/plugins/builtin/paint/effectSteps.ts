// Image effects an agent asks for, as the steps the Effects panel would run.
import type { EffectInputs, EffectParameter, ImageEffect } from "../../types";
import { defaultValues } from "../media/effectSettings";
import { settingKind, stepOf, type EffectStep } from "../media/image/effectStack";
import { effectValues } from "../media/timelineSteps";

const mostSteps = 20;
const same = (a: string, b: unknown) => a.trim().toLowerCase() === String(b ?? "").trim().toLowerCase();

function checked(p: EffectParameter, value: number | string, layers: { id: number; name: string }[]): number | string {
  if (p.type === "choice") {
    const option = p.options.find((o) => same(o, value));
    if (option === undefined) throw new Error(`${p.key} is one of: ${p.options.join(", ")}.`);
    return option;
  }
  if (p.type === "color" && !/^#[0-9a-f]{6}$/i.test(String(value))) throw new Error(`${p.key} is a color like #ffcc00.`);
  if (p.type === "layer" && value) {
    const layer = layers.find((l) => same(l.name, value));
    if (!layer) throw new Error(`No layer "${value}" for ${p.key}. Layers: ${layers.map((l) => l.name).join(", ") || "none"}.`);
    return layer.id;
  }
  if (p.type === "palette" && value && !/^#[0-9a-f]{6}(\s*,\s*#[0-9a-f]{6})*$/i.test(String(value))) throw new Error(`${p.key} is a list of colors like "#102030, #ffcc00".`);
  return value;
}

// `text`: a JSON list of {"effect", "values"}, run in order.
export function effectSteps(text: unknown, effects: ImageEffect[], layers: { id: number; name: string }[]): EffectStep[] {
  let list: unknown;
  try {
    list = JSON.parse(String(text));
  } catch {
    throw new Error("effects must be a JSON list of effects.");
  }
  if (!Array.isArray(list) || !list.length || list.length > mostSteps) throw new Error(`effects must list 1 to ${mostSteps} effects.`);
  return (list as ({ effect?: unknown; values?: unknown } | null)[]).map((item) => {
    const effect = effects.find((e) => same(e.label, item?.effect));
    if (!effect) throw new Error(`No effect "${String(item?.effect ?? "")}". paint_effects lists them.`);
    const { parameters = [] } = settingKind(effect);
    const given = Object.entries(effectValues(parameters, item?.values)).map(([key, value]) => [key, checked(parameters.find((p) => p.key === key)!, value, layers)]);
    return stepOf(effect, { type: effect.label, on: true, values: { ...defaultValues(parameters), ...Object.fromEntries(given) } });
  });
}

export function stepInputs({ effect, values }: EffectStep, pixels: (layerId: number) => ImageData): EffectInputs {
  const inputs: EffectInputs = { layers: {}, palettes: {} };
  for (const { type, key } of effect.parameters ?? []) {
    const value = values[key];
    if (!value) continue;
    if (type === "layer") inputs.layers[key] = pixels(Number(value));
    else if (type === "palette") inputs.palettes[key] = String(value).split(",").map((c) => c.trim());
  }
  return inputs;
}
