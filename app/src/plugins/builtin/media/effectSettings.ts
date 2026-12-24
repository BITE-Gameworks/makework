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

// Where an effect of `own` sits that matches the one at `index` in another list: the same kind, counted from the top.
export function matchingEffect(own: readonly EffectSetting[], other: readonly EffectSetting[], index: number): number {
  const { type } = other[index]!;
  let before = other.slice(0, index).filter((e) => e.type === type).length;
  return own.findIndex((e) => e.type === type && before-- === 0);
}

// The change that turned `before` into `after`, made to another region's effects: what else that one has stays.
// `shown` and `ownShown` give an effect's settings now, for ones that change over time.
export function changedAlike<E extends EffectSetting>(own: E[], before: E[], after: E[], shown = (e: E) => e.values, ownShown = shown): E[] {
  if (own === before) return after;
  if (after.length > before.length) return [...own, ...after.filter((e) => !before.includes(e)).map((e) => structuredClone(e))];
  if (after.length < before.length) {
    const removed = new Set(before.flatMap((e, i) => (after.includes(e) ? [] : [matchingEffect(own, before, i)])));
    return own.filter((_, i) => !removed.has(i));
  }
  const changed = after.findIndex((e, i) => e !== before[i] && !before.includes(e));
  if (changed < 0) {
    const alike = own.length === before.length && own.every((e, i) => e.type === before[i]!.type);
    return alike ? after.map((e) => own[before.indexOf(e)]!) : own;
  }
  const [was, now] = [before[changed]!, after[changed]!];
  const at = matchingEffect(own, before, changed);
  if (at < 0) return own;
  const old = shown(was);
  const set = Object.entries(now.values).filter(([key, value]) => value !== old[key]);
  const values = set.length ? { ...ownShown(own[at]!), ...Object.fromEntries(set) } : own[at]!.values;
  return own.map((e, i) => (i === at ? { ...e, on: now.on === was.on ? e.on : now.on, values } : e));
}

export type NumberParameter = Extract<EffectParameter, { type: "number" }>;

export const defaultValues = (parameters: readonly EffectParameter[] = []): EffectValues =>
  Object.fromEntries(parameters.map((p) => [p.key, p.default]));

// How many decimals show every step of a number, as it is written (a percentage's 0.01 is a whole number).
export function shownDecimals({ step = 1, scale = 1 }: Pick<NumberParameter, "step" | "scale">) {
  return Math.max(0, Math.ceil(-Math.log10(step * scale) - 1e-9));
}
