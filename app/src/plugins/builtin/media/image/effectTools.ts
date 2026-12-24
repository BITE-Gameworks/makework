import type { EffectInputs, EffectParameter, EffectValues, ImageEffect } from "../../../types";
import { onGpu, type GpuEffect } from "./gpu";
import { common } from "./gpuEffects";

export const number = (key: string, label: string, min: number, max: number, initial: number, suffix = "", step = 1): EffectParameter =>
  ({ type: "number", key, label, min, max, default: initial, suffix, step });
export const choice = (key: string, label: string, options: string[]): EffectParameter =>
  ({ type: "choice", key, label, options, default: options[0] });
export const color = (key: string, label: string, initial: string): EffectParameter => ({ type: "color", key, label, default: initial });
export const seed = number("seed", "Seed", 0, 9999, 1);
export const strength = number("strength", "Strength", 0, 100, 75, "%");
export const seamless = choice("seamless", "Seamless", ["Off", "On"]);
export const clamp = (v: number, max = 1) => Math.min(max, Math.max(0, v));
export const wrap = (v: number, size: number) => ((v % size) + size) % size;
export const luma = (src: Uint8ClampedArray, i: number) => (src[i] + 2 * src[i + 1] + src[i + 2]) / 4;
export const rgb = (value: number) => [value >> 16, (value >> 8) & 255, value & 255];
export const radians = (angle: number) => angle * Math.PI / 180;

export function random(x: number, y: number) {
  let n = Math.imul(x, 374761393) + Math.imul(y, 668265263);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

export const shader = common + `
uniform sampler2D auxiliary, original;
float luma(vec4 c) { return dot(c.rgb,vec3(.25,.5,.25)); }
vec3 rgb(float value) {
  int n = int(value);
  return vec3(n >> 16, (n >> 8) & 255, n & 255) / 255.;
}
bool outside(ivec2 p) { return any(lessThan(p,ivec2(0))) || any(greaterThanEqual(p,textureSize(source,0))); }
vec4 sampleAt(ivec2 p) { return outside(p) ? vec4(0.) : pixel(p); }
ivec2 nearest(vec2 p) { return ivec2(floor(p+.5)); }
`;

export type Settings = Record<string, number>;
type Render = (image: ImageData, v: Settings, inputs?: EffectInputs) => Generator<number> | void;
type Plan = (image: ImageData | null, v: Settings, inputs?: EffectInputs) => ReturnType<NonNullable<GpuEffect["gpuWork"]>>;

export function effect(label: string, category: string, parameters: EffectParameter[], render: Render,
  gpu?: string | Plan, cost = 1, presets?: ImageEffect["presets"]): GpuEffect {
  const settings = (values: EffectValues = {}) => {
    const v: Settings = {};
    for (const field of parameters) {
      const value = values[field.key] ?? field.default;
      if (field.type === "choice") v[field.key] = Math.max(0, field.options.indexOf(String(value)));
      else if (field.type === "color") v[field.key] = parseInt(String(value).slice(1), 16);
      else if (field.type === "number") v[field.key] = Number(value);
    }
    return v;
  };
  const plain: ImageEffect = {
    label, category, parameters, presets,
    apply(image, _amount, values, inputs) {
      const steps = render(image, settings(values), inputs);
      if (steps) while (!steps.next().done) continue;
    },
    *previewSteps(image, _amount, values, inputs) {
      const steps = render(image, settings(values), inputs);
      if (steps) yield* steps;
    },
  };
  if (!gpu) return plain;
  return onGpu(plain, (image, _amount, values, inputs) => {
    const v = settings(values);
    if (typeof gpu === "string") return { passes: [{ shader: gpu, uniforms: v }], cost };
    const work = gpu(image, v, inputs);
    return typeof work === "object" ? { cost, ...work } : work;
  });
}
