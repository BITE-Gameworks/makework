// Random mixes of effects that go well together, a little different each time.
import type { EffectValues } from "../../types";
import { defaultValues, type EffectKind, type EffectSetting } from "./effectSettings";

export interface Mix { name: string; effects: readonly (readonly [type: string, values: EffectValues])[] }
export interface Surprise { name: string; effects: EffectSetting[] }

export const soundMixes: Mix[] = [
  { name: "Old radio", effects: [["telephone", { drive: 0.4 }], ["reverb", { size: 0.8, mix: 0.15 }]] },
  { name: "Cathedral", effects: [["highpass", { frequency: 180 }], ["reverb", { size: 5, decay: 2.5, brightness: 0.5, mix: 0.45 }]] },
  { name: "Under water", effects: [["lowpass", { frequency: 650, q: 1.5 }], ["chorus", { rate: 0.6, depth: 0.005, mix: 0.6 }]] },
  { name: "Dream", effects: [["chorus", { rate: 0.5, depth: 0.004, mix: 0.45 }], ["pingpong", { time: 0.35, feedback: 0.45, mix: 0.3 }], ["reverb", { size: 3.5, mix: 0.35 }]] },
  { name: "Game console", effects: [["bitcrush", { bits: 6, downsample: 6 }], ["echo", { time: 0.18, feedback: 0.25, mix: 0.2 }]] },
  { name: "Worn tape", effects: [["distortion", { drive: 0.15, tone: 5000, mix: 0.6 }], ["lowpass", { frequency: 5200 }], ["flanger", { rate: 0.2, depth: 0.001, feedback: 0.2, mix: 0.25 }]] },
  { name: "Dub", effects: [["eq", { low: 5, high: -4 }], ["echo", { time: 0.38, feedback: 0.6, mix: 0.4 }]] },
  { name: "Space call", effects: [["phaser", { rate: 0.3, mix: 0.6 }], ["pingpong", { time: 0.22, feedback: 0.4, mix: 0.3 }]] },
  { name: "Close and warm", effects: [["compressor", { threshold: -26, ratio: 4, makeup: 6 }], ["eq", { low: 3, mid: -1.5, high: 2 }]] },
  { name: "Pulse", effects: [["autowah", { rate: 2, depth: 0.7, q: 5 }], ["tremolo", { rate: 4, depth: 0.5 }]] },
];

export const pictureMixes: Mix[] = [
  { name: "Golden hour", effects: [["Color grade", { temperature: 32, exposure: 0.2, vibrance: 20, highlights: 10 }], ["Glow", { mode: "Bloom", radius: 26, strength: 35, threshold: 180 }]] },
  { name: "Cinema", effects: [["Color grade", { shadowsColor: "#409898", highlightsColor: "#c89050", contrast: 14 }], ["Vignette", { strength: 35, radius: 45 }], ["Film grain", { strength: 7 }]] },
  { name: "Old photo", effects: [["Color grade", { shadows: 18, contrast: -10, saturation: -35, temperature: 24 }], ["Vignette", { strength: 45, radius: 40 }], ["Film grain", { strength: 14 }]] },
  { name: "Noir", effects: [["Color grade", { saturation: -100, contrast: 42 }], ["Vignette", { strength: 60, radius: 35 }], ["Film grain", { strength: 12 }]] },
  { name: "Night", effects: [["Color grade", { exposure: -0.6, temperature: -34, saturation: -15 }], ["Glow", { mode: "Bloom", radius: 32, strength: 45, threshold: 150 }]] },
  { name: "Videotape", effects: [["Analog display", { mode: "VHS", curve: 0, scan: 14, bleed: 4, noise: 12, jitter: 3 }], ["Color grade", { saturation: 15, shadows: 8 }]] },
  { name: "Comic", effects: [["Palette reduction", { mode: "Posterize", levels: 6, strength: 80 }], ["Halftone", { mode: "Comic dots", size: 6 }]] },
  { name: "Painting", effects: [["Kuwahara", { radius: 4 }], ["Color grade", { vibrance: 30, contrast: 8 }]] },
  { name: "Broken signal", effects: [["Glitch", { shift: 14, red: -5, blue: 5, band: 12 }], ["Color grade", { contrast: 15, saturation: 12 }]] },
  { name: "Fairy light", effects: [["Color grade", { tint: 14, exposure: 0.15, contrast: -8 }], ["Light rays", { strength: 30, lengthPct: 45, threshold: 170 }]] },
];

const spread = 0.25;

// `last`: the mix shown before, which doesn't come twice in a row. Null when nothing it knows fits.
export function surprise(mixes: Mix[], kindOf: (type: string) => EffectKind | undefined, last: string | null, random = Math.random): Surprise | null {
  const usable = mixes.filter((m) => m.effects.every(([type]) => kindOf(type)));
  const fresh = usable.filter((m) => m.name !== last);
  const list = fresh.length ? fresh : usable;
  const mix = list[Math.floor(random() * list.length)];
  if (!mix) return null;
  const effects = mix.effects.map(([type, wanted]): EffectSetting => {
    const parameters = kindOf(type)!.parameters ?? [];
    const varied = Object.fromEntries(Object.entries(wanted).map(([key, value]) => {
      const p = parameters.find((x) => x.key === key);
      if (p?.type !== "number" || typeof value !== "number") return [key, value];
      const step = p.step ?? 1;
      const off = value * (1 - spread + random() * spread * 2);
      return [key, Math.min(p.max, Math.max(p.min, Number((Math.round(off / step) * step).toFixed(6))))];
    }));
    return { type, on: true, values: { ...defaultValues(parameters), ...varied } };
  });
  return { name: mix.name, effects };
}
