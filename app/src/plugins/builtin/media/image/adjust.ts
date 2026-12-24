// Color adjustments of a layer's pixels: hue and saturation, light, levels and a gradient map. Transparency stays.
import { rgbOf } from "./gradient";

export interface Adjustments {
  hue: { hue: number; saturation: number; lightness: number };          // degrees; -1 to 1; -1 to 1
  light: { brightness: number; contrast: number };                      // -1 to 1
  levels: { black: number; white: number; gamma: number };              // 0 to 255; below 1 darkens the middle
  map: { shadows: string; highlights: string; amount: number };         // amount 0 to 1
}
export type AdjustKind = keyof Adjustments;
export type Adjustment = { [K in AdjustKind]: { kind: K } & Adjustments[K] }[AdjustKind];

export const neutral: Adjustments = {
  hue: { hue: 0, saturation: 0, lightness: 0 },
  light: { brightness: 0, contrast: 0 },
  levels: { black: 0, white: 255, gamma: 1 },
  map: { shadows: "#1b1035", highlights: "#ffd9a0", amount: 1 },
};

export function changesNothing(a: Adjustment): boolean {
  if (a.kind === "hue") return !a.hue && !a.saturation && !a.lightness;
  if (a.kind === "light") return !a.brightness && !a.contrast;
  if (a.kind === "levels") return a.black === 0 && a.white === 255 && a.gamma === 1;
  return a.amount === 0;
}

const curve = (f: (v: number) => number) => Uint8ClampedArray.from({ length: 256 }, (_, v) => f(v));

const channel = (p: number, q: number, t: number) => {
  const h = t < 0 ? t + 1 : t > 1 ? t - 1 : t;
  return h < 1 / 6 ? p + (q - p) * 6 * h : h < 1 / 2 ? q : h < 2 / 3 ? p + (q - p) * (2 / 3 - h) * 6 : p;
};

// Changes RGBA pixels in place.
export function adjustPixels(data: Uint8ClampedArray, a: Adjustment) {
  if (a.kind === "light" || a.kind === "levels") {
    let table: Uint8ClampedArray;
    if (a.kind === "light") {
      // Full contrast leaves only black and white, none leaves gray.
      const k = a.contrast < 0 ? 1 + a.contrast : 1 / Math.max(0.001, 1 - a.contrast);
      table = curve((v) => (v - 127.5) * k + 127.5 + a.brightness * 255);
    } else {
      const range = Math.max(1, a.white - a.black);
      table = curve((v) => Math.min(1, Math.max(0, (v - a.black) / range)) ** (1 / a.gamma) * 255);
    }
    for (let i = 0; i < data.length; i += 4) for (let c = 0; c < 3; c++) data[i + c] = table[data[i + c]!]!;
    return;
  }
  if (a.kind === "map") {
    const [low, high] = [rgbOf(a.shadows), rgbOf(a.highlights)];
    const tables = [0, 1, 2].map((c) => curve((v) => low[c]! + ((high[c]! - low[c]!) * v) / 255));
    for (let i = 0; i < data.length; i += 4) {
      const light = Math.round(data[i]! * 0.299 + data[i + 1]! * 0.587 + data[i + 2]! * 0.114);
      for (let c = 0; c < 3; c++) data[i + c] = data[i + c]! * (1 - a.amount) + tables[c]![light]! * a.amount;
    }
    return;
  }
  for (let i = 0; i < data.length; i += 4) {
    if (!data[i + 3]) continue;
    const [r, g, b] = [data[i]! / 255, data[i + 1]! / 255, data[i + 2]! / 255];
    const most = Math.max(r, g, b);
    const least = Math.min(r, g, b);
    const span = most - least;
    let l = (most + least) / 2;
    let s = span ? span / (1 - Math.abs(2 * l - 1)) : 0;
    let h = !span ? 0 : most === r ? (g - b) / span : most === g ? (b - r) / span + 2 : (r - g) / span + 4;
    h = (((h / 6 + a.hue / 360) % 1) + 1) % 1;
    s = Math.min(1, s * (1 + a.saturation));
    l = a.lightness < 0 ? l * (1 + a.lightness) : l + (1 - l) * a.lightness;
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    data[i] = channel(p, q, h + 1 / 3) * 255;
    data[i + 1] = channel(p, q, h) * 255;
    data[i + 2] = channel(p, q, h - 1 / 3) * 255;
  }
}
