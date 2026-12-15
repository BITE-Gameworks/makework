import { expect, it } from "vitest";
import { effects, pasteAlpha } from "../../../../src/plugins/builtin/paint/effects";
import { extractPalette } from "../../../../src/plugins/builtin/paint/palettes";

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
  expect(extractPalette(bytes)).toHaveLength(128);
  expect(extractPalette(bytes.slice(0, 4))).toEqual(["#000000"]);
});

it.each(effects)("runs $label deterministically on a narrow strip", ({ label }) => {
  const bytes = Array.from({ length: 128 }, (_, i) => i * 2);
  expect(run(label, bytes, 1, 1)).toEqual(run(label, bytes, 1, 1));
});
