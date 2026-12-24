// How every channel describes an effect's settings and keeps them, whether the effect changes sound or pictures.
import type { EffectParameter, EffectValues } from "../../types";

export interface EffectKind {
  // Kept in saved work, so it never changes; the label may.
  type: string;
  label: string;
  category?: string;
  parameters?: readonly EffectParameter[];
  presets?: readonly { label: string; values: EffectValues }[];
}

// An effect in use.
export interface EffectSetting { type: string; on: boolean; values: EffectValues }

export type NumberParameter = Extract<EffectParameter, { type: "number" }>;

export const defaultValues = (parameters: readonly EffectParameter[] = []): EffectValues =>
  Object.fromEntries(parameters.map((p) => [p.key, p.default]));

// How many decimals show every step of a number, as it is written (a percentage's 0.01 is a whole number).
export function shownDecimals({ step = 1, scale = 1 }: Pick<NumberParameter, "step" | "scale">) {
  return Math.max(0, Math.ceil(-Math.log10(step * scale) - 1e-9));
}
