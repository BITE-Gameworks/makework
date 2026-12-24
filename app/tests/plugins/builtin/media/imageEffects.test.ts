import { expect, it } from "vitest";
import type { EffectInputs, EffectValues } from "../../../../src/plugins/types";
import { effects } from "../../../../src/plugins/builtin/media/image/effects";
import { stackedEffect } from "../../../../src/plugins/builtin/media/image/effectStack";
import { needsPixels } from "../../../../src/plugins/builtin/media/image/gpu";
import { accelerated } from "../../../../src/plugins/builtin/media/image/gpuEffects";

function image(width: number, height: number) {
  const data = Uint8ClampedArray.from({ length: width * height * 4 }, (_, i) => (i * 73 + Math.floor(i / 7)) % 256);
  return { width, height, data } as ImageData;
}

const effect = (name: string) => effects.find((item) => item.label === name)!;
const pixel = ({ data, width }: ImageData, x: number, y: number) => data.slice(4 * (x + y * width), 4 * (x + y * width + 1));

it("keeps the two artistic filters independent of noise and smoothing", () => {
  const names = effects.map((item) => item.label);
  expect(new Set(names).size).toBe(names.length);
  const outputs = ["Oil painting", "Stained glass", "Anisotropic Kuwahara", "Voronoi noise"].map((name) => {
    const input = image(23, 19);
    effect(name).apply(input, 1);
    return input.data.join(",");
  });
  expect(new Set(outputs).size).toBe(4);
});

it.each(["None", "Ordered", "Floyd–Steinberg", "Blue noise"])("limits %s to the chosen palette and preserves opacity", (dither) => {
  const input = image(31, 9), before = input.data.slice();
  input.data[3] = before[3] = 0;
  effect("Palette reduction").apply(input, 1, { dither }, { layers: {}, palettes: { palette: ["#ff0000", "#0000ff"] } });
  expect(input.data.slice(0, 4)).toEqual(before.slice(0, 4));
  for (let i = 0; i < input.data.length; i += 4) {
    expect(input.data[i + 3]).toBe(before[i + 3]);
    if (before[i + 3]) expect(["255,0,0", "0,0,255"]).toContain(input.data.slice(i, i + 3).join(","));
  }
});

it.each(["Simplex noise", "Voronoi noise", "Organic texture", "Tile pattern", "Make seamless"])("matches both pairs of edges for %s", (name) => {
  const input = image(39, 21);
  effect(name).apply(input, 1, { seamless: "On", warp: 52, octaves: 3, fractal: "Ridged", rows: 7 });
  for (let x = 0; x < input.width; x++) expect(pixel(input, x, 0)).toEqual(pixel(input, x, input.height - 1));
  for (let y = 0; y < input.height; y++) expect(pixel(input, 0, y)).toEqual(pixel(input, input.width - 1, y));
});

it("resolves the map for each stack step without editing the source layer", () => {
  const map = image(3, 1), input = image(3, 1), before = input.data.slice();
  map.data.set([192,128,0,255, 192,128,0,255, 192,128,0,255]);
  const original = map.data.slice();
  const values = { map: 13, dx: 2, dy: 0, boundary: "Repeat" };
  const stack = stackedEffect([{ effect: accelerated(effect("Displacement map")), amount: 1, visible: true, values }],
    (step) => ({ layers: step.values.map === 13 ? { map } : { map: input }, palettes: {} }))!;
  const steps = stack.previewSteps!(input, 1);
  while (!steps.next().done) continue;
  expect([...input.data]).toEqual([...before.slice(4), ...before.slice(0, 4)]);
  expect(map.data).toEqual(original);
});

it("routes each preset through the same fallback as its direct filter", () => {
  for (const item of effects) for (const preset of item.presets ?? []) {
    const direct = image(19, 15), preview = image(19, 15);
    const values: EffectValues = Object.fromEntries(item.parameters!.map((p) => [p.key, p.default]));
    for (const key in preset.values) expect(values).toHaveProperty(key);
    Object.assign(values, preset.values);
    const inputs: EffectInputs = { layers: {}, palettes: {} };
    item.apply(direct, 1, values, inputs);
    const steps = accelerated(item).previewSteps!(preview, 1, values, inputs);
    while (!steps.next().done) continue;
    expect(preview.data, item.label).toEqual(direct.data);
  }
});

it("produces seeded reaction patterns and supports cancelling a preview", () => {
  const render = (seed: number) => {
    const input = image(32, 32);
    effect("Reaction-diffusion").apply(input, 1, { seed, iterations: 50 });
    return input.data;
  };
  expect(render(9)).toEqual(render(9));
  expect(render(9)).not.toEqual(render(10));
  const input = image(128, 128), original = input.data.slice();
  const steps = effect("Reaction-diffusion").previewSteps!(input, 1, { iterations: 500 });
  expect(steps.next().done).toBe(false);
  steps.return(undefined);
  expect(input.data).toEqual(original);
});

it("distinguishes the sign of a silhouette distance and removes only stray points", () => {
  const input = image(9, 9);
  input.data.fill(0);
  for (let y = 3; y <= 5; y++) for (let x = 3; x <= 5; x++) input.data[(9 * y + x) * 4 + 3] = 255;
  input.data[3] = 255;
  effect("Isolated pixel removal").apply(input, 1);
  expect(input.data[3]).toBe(0);
  expect(pixel(input, 3, 3)[3]).toBe(255);
  effect("Distance field").apply(input, 1, { radius: 4 });
  expect(pixel(input, 4, 4)[0]).toBeGreaterThan(pixel(input, 3, 3)[0]);
  expect(pixel(input, 3, 3)[0]).toBeGreaterThan(127);
  expect(pixel(input, 2, 3)[0]).toBeLessThan(127);
});

it.each(effect("Reaction-diffusion").presets!)("keeps light and dark regions in $label", ({ values }) => {
  const input = image(128, 128);
  effect("Reaction-diffusion").apply(input, 1, values);
  const red = input.data.filter((_, i) => i % 4 === 0);
  expect(red.filter((n) => n < 80).length).toBeGreaterThan(red.length / 6);
  expect(red.filter((n) => n > 170).length).toBeGreaterThan(red.length / 6);
});

it("asks for the picture only when the settings depend on its pixels", () => {
  const work = (name: string, values: EffectValues, inputs?: EffectInputs) => accelerated(effect(name)).gpuWork!(null, 1, values, inputs);
  const bevel = { source: "Auto", strength: 50, step: 2 };
  expect(work("Bevel", bevel)).toBe(needsPixels);
  expect(work("Bevel", { ...bevel, source: "Alpha" })).toMatchObject({ passes: [{}] });
  expect(work("Color to alpha", {})).toMatchObject({ passes: [{}] });
  expect(work("Color to alpha", { area: "Edges only" })).toBeUndefined();
});
