// Keys: values set at moments in time, with the values between them blended. Used by rigs, clips and effect settings.
import type { EffectValues } from "../../types";
import { hexToRgb, parseHex, rgbToHex } from "../../../ui/color";

export type Ease = "linear" | "smooth" | "step";
export interface Key<V extends number | string = number> {
  t: number;        // seconds
  v: V;
  ease: Ease;       // how the value goes on to the next key
}
// Effect settings that change over time, by parameter.
export type SettingKeys = Record<string, Key<number | string>[]>;

export const eases: { value: Ease; label: string }[] = [
  { value: "smooth", label: "Smooth" }, { value: "linear", label: "Linear" }, { value: "step", label: "Step" },
];

// Times closer than this are the same moment.
const sameMoment = 1e-4;
export const near = (a: number, b: number) => Math.abs(a - b) < sameMoment;

const eased = (ease: Ease, u: number) => (ease === "step" ? 0 : ease === "smooth" ? u * u * (3 - 2 * u) : u);

// Numbers and colors blend; anything else stays until the next key.
function blend<V extends number | string>(a: V, b: V, u: number): V {
  if (typeof a === "number" && typeof b === "number") return (a + (b - a) * u) as V;
  const [from, to] = [parseHex(String(a)), parseHex(String(b))];
  if (!from || !to || u <= 0) return a;
  const [x, y] = [hexToRgb(from), hexToRgb(to)];
  return rgbToHex({ r: x.r + (y.r - x.r) * u, g: x.g + (y.g - x.g) * u, b: x.b + (y.b - x.b) * u }) as V;
}

// The value of keys at a time: held before the first and after the last.
export function sample<V extends number | string>(keys: readonly Key<V>[], t: number): V | undefined {
  if (!keys.length) return undefined;
  if (t <= keys[0]!.t) return keys[0]!.v;
  for (let i = 0; i < keys.length - 1; i++) {
    const [a, b] = [keys[i]!, keys[i + 1]!];
    if (t < b.t) return blend(a.v, b.v, eased(a.ease, (t - a.t) / (b.t - a.t)));
  }
  return keys.at(-1)!.v;
}

// The area under keys from 0 to `t`: how far something has come whose speed they set.
export function integrate(keys: readonly Key[], t: number): number {
  if (!keys.length) return 0;
  const upTo = (end: number) => {
    let area = keys[0]!.v * Math.min(end, keys[0]!.t);
    for (let i = 0; i < keys.length && keys[i]!.t < end; i++) {
      const [a, b] = [keys[i]!, keys[i + 1]];
      if (!b) return area + a.v * (end - a.t);
      const span = b.t - a.t;
      const u = Math.min(1, (end - a.t) / span);
      const eased = a.ease === "step" ? 0 : a.ease === "smooth" ? u ** 3 - u ** 4 / 2 : u * u / 2;
      area += span * (a.v * u + (b.v - a.v) * eased);
    }
    return area;
  };
  return upTo(t) - upTo(0);
}

export const keyAt = <V extends number | string>(keys: readonly Key<V>[], t: number) => keys.find((k) => near(k.t, t));

const inOrder = <V extends number | string>(keys: Key<V>[]) => keys.sort((a, b) => a.t - b.t);

// The keys with one set at `t`. One already there keeps its easing.
export function withKeyAt<V extends number | string>(keys: readonly Key<V>[], t: number, v: V, ease: Ease = "smooth"): Key<V>[] {
  return inOrder([...withoutKeyAt(keys, t), { t, v, ease: keyAt(keys, t)?.ease ?? ease }]);
}

export const withoutKeyAt = <V extends number | string>(keys: readonly Key<V>[], t: number) => keys.filter((k) => !near(k.t, t));

// The keys with the one at `from` moved to `to`, in place of any there.
export function movedKey<V extends number | string>(keys: readonly Key<V>[], from: number, to: number): Key<V>[] {
  const key = keyAt(keys, from);
  return key ? inOrder([...withoutKeyAt(withoutKeyAt(keys, from), to), { ...key, t: to }]) : [...keys];
}

export const withEaseAt = <V extends number | string>(keys: readonly Key<V>[], t: number, ease: Ease) =>
  keys.map((k) => (near(k.t, t) ? { ...k, ease } : k));

// An effect's settings at a moment, its keyed ones in place of the fixed ones.
export function valuesAt(values: EffectValues, keys: SettingKeys | undefined, t: number): EffectValues {
  if (!keys) return values;
  const keyed = Object.entries(keys).flatMap(([name, list]) => (list.length ? [[name, sample(list, t)!]] : []));
  return { ...values, ...Object.fromEntries(keyed) };
}
