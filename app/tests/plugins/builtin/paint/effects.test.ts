import { expect, it } from "vitest";
import { effects, pasteAlpha } from "../../../../src/plugins/builtin/media/image/effects";
import { extractPalette } from "../../../../src/plugins/builtin/media/image/palettes";

function run(label: string, bytes: number[], width: number, amount = 0.1) {
  const data = new Uint8ClampedArray(bytes);
  effects.find((e) => e.label === label)!.apply({ data, width, height: bytes.length / 4 / width } as ImageData, amount);
  return [...data];
}

it("blurs opacity without bleeding transparent colors", () => {
  expect(run("Box blur", [255, 0, 0, 255, 0, 0, 255, 0], 2)).toEqual([255, 0, 0, 170, 255, 0, 0, 85]);
});

it("maps flat depth to the outward normal", () => {
  expect(run("Depth to normal map", [10, 10, 10, 70], 1)).toEqual([128, 128, 255, 70]);
});

it("uses brightness and opacity as an alpha mask", () => {
  const pixels = new Uint8ClampedArray([1, 2, 3, 4]);
  pasteAlpha(pixels, new Uint8ClampedArray([255, 255, 255, 128]));
  expect([...pixels]).toEqual([1, 2, 3, 128]);
});

it("reduces a large palette and keeps exact small palettes", () => {
  const bytes = new Uint8ClampedArray(4096);
  for (let i = 0; i < 1024; i++) bytes.set([i % 256, (i >> 8) * 32, 0, 255], i * 4);
  expect(extractPalette(bytes, 128)).toHaveLength(128);
  expect(extractPalette(bytes, 7)).toHaveLength(7);
  expect(extractPalette(bytes.slice(0, 4))).toEqual(["#000000"]);
});

it.each(effects)("runs $label deterministically on a narrow strip", ({ label }) => {
  const bytes = Array.from({ length: 128 }, (_, i) => i * 2);
  expect(run(label, bytes, 1, 1)).toEqual(run(label, bytes, 1, 1));
});

it("keeps anisotropic Kuwahara aligned to a noisy vertical edge", () => {
  const data = Array.from({ length: 17 * 17 }, (_, i) => {
    const value = (i % 17 < 8 ? 25 : 205) + (i % 2) * 20;
    return [value, value, value, 245];
  }).flat();
  const out = run("Anisotropic Kuwahara", data, 17, 0.5);
  const left = (8 * 17 + 7) * 4;
  expect(out[left]).toBeLessThan(45);
  expect(out[left + 4]).toBeGreaterThan(205);
  expect(out[left + 3]).toBe(245);
  expect(out).not.toEqual(run("Kuwahara", data, 17, 0.5));
});

it("finishes the incremental anisotropic preview with the same pixels as direct filtering", () => {
  const effect = effects.find((item) => item.label === "Anisotropic Kuwahara")!;
  const bytes = Array.from({ length: 4 * 21 * 21 }, (_, i) => (i * 31) % 256);
  const data = new Uint8ClampedArray(bytes);
  const steps = effect.previewSteps!({ data, width: 21, height: 21 } as ImageData, 0.5);
  while (!steps.next().done) continue;
  expect([...data]).toEqual(run(effect.label, bytes, 21, 0.5));
});

it("distinguishes Voronoi feature distances, placement and distance metrics", () => {
  const noise = effects.find((effect) => effect.label === "Voronoi noise")!;
  const sample = (mode: string, metric = "Euclidean", jitter = 0, seed = 1) => {
    const data = new Uint8ClampedArray(100 * 4);
    noise.apply({ width: 10, height: 10, data } as ImageData, 0.5, { scale: 10, mode, metric, jitter, seed });
    return data;
  };
  expect(sample("F1")[55 * 4]).toBe(0);
  expect(sample("F2")[55 * 4]).toBe(255);
  expect(sample("F2 - F1")[50 * 4]).toBe(0);
  expect(sample("F1", "Manhattan")[0]).toBe(255);
  expect(sample("F1", "Chebyshev")[0]).toBe(128);
  expect(sample("F1", "Euclidean", 100)).not.toEqual(sample("F1", "Euclidean", 100, 2));
});

it("supports every built-in effect with its declared parameters", () => {
  for (const effect of effects) {
    const values = Object.fromEntries(effect.parameters!.map((field) => [field.key, field.default]));
    const data = new Uint8ClampedArray(4 * 32 * 32).fill(200);
    effect.apply({ width: 32, height: 32, data } as ImageData, 0.5, values);
    expect(Object.keys(values).length).toBeGreaterThan(1);
  }
});

it("groups related colors and ranks their combined frequency ahead of individual colors", () => {
  const bytes = new Uint8ClampedArray([
    0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255, 255,
    240, 0, 0, 255, 240, 0, 0, 255, 244, 0, 0, 255, 244, 0, 0, 255,
    0, 255, 0, 0,
  ]);
  expect(extractPalette(bytes, 2)).toEqual(["#f20000", "#0000ff"]);
  expect(extractPalette(bytes, 8)).toEqual(["#0000ff", "#f00000", "#f40000"]);
  expect(extractPalette(bytes, 1)).toHaveLength(1);
});

it("bevels opaque boundaries and internal edges without changing opacity", () => {
  const effect = effects.find((item) => item.label === "Bevel")!;
  const data = new Uint8ClampedArray(20 * 9 * 4);
  for (let i = 0; i < data.length; i += 4) {
    const gray = (i / 4) % 20 < 10 ? 60 : 180;
    data.set([gray, gray, gray, 255], i);
  }
  effect.apply({ data, width: 20, height: 9 } as ImageData, 0.5, { angle: 180, step: 3 });
  const at = (x: number) => data[(80 + x) * 4];
  expect(at(0)).toBeGreaterThan(60);
  expect(at(5)).toBe(60);
  expect(at(10)).toBeGreaterThan(180);
  expect(at(19)).toBeLessThan(180);
  expect(data.every((v, i) => i % 4 !== 3 || v === 255)).toBe(true);
});

it("keeps the original detail at zero anisotropic filter strength", () => {
  const effect = effects.find((item) => item.label === "Anisotropic Kuwahara")!;
  const data = Uint8ClampedArray.from({ length: 16 * 16 * 4 }, (_, i) => (i * 43) % 256);
  const original = data.slice();
  const image = { data, width: 16, height: 16 } as ImageData;
  effect.apply(image, 0.5, { sharpness: 1, blend: 0 });
  expect(data).toEqual(original);
  effect.apply(image, 0.5, { sharpness: 1, blend: 100 });
  expect(data).not.toEqual(original);
});

it("lists denoise under noise", () => {
  expect(effects.find((effect) => effect.label === "Denoise")?.category).toBe("Noise");
});
