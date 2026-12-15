import { expect, it } from "vitest";
import { modifyPixels } from "../../../../src/plugins/builtin/paint/modifiers";

const off = { mix: false, wet: false, drip: false, canvas: false };
const pixel = { x: 0, y: 0, w: 1, h: 1 };

it("mixes blue and yellow toward green on painted areas only", () => {
  const data = new Uint8ClampedArray([0, 0, 255, 255, 0, 0, 255, 255]);
  modifyPixels(data, new Uint8ClampedArray([255, 255, 0, 255, 255, 255, 0, 0]), { ...pixel, w: 2 }, { ...off, mix: true });
  expect(data[1]).toBeGreaterThan(Math.max(data[0], data[2]));
  expect([...data.slice(4)]).toEqual([0, 0, 255, 255]);
});

it("spreads wet color into clear neighbors", () => {
  const data = new Uint8ClampedArray(36);
  data.set([90, 10, 50, 255], 16);
  modifyPixels(data, undefined, { ...pixel, w: 3, h: 3 }, { ...off, wet: true });
  expect([...data.slice(0, 3)]).toEqual([90, 10, 50]);
  expect(data[3]).toBeGreaterThan(0);
  expect(data[19]).toBeLessThan(255);
});

it("drips downward and stops at another mark", () => {
  const data = new Uint8ClampedArray(24);
  data.set([90, 10, 50, 255]);
  data.set([255, 0, 0, 255], 12);
  modifyPixels(data, undefined, { ...pixel, h: 6 }, { ...off, drip: true });
  expect(data[4]).toBe(90);
  expect(data[12]).toBe(255);
});

it("anchors the weave to picture coordinates", () => {
  const data = new Uint8ClampedArray(8).fill(255), single = data.slice(4);
  modifyPixels(data, undefined, { ...pixel, w: 2 }, { ...off, canvas: true });
  modifyPixels(single, undefined, { ...pixel, x: 1 }, { ...off, canvas: true });
  expect(data[7]).toBe(single[3]);
  expect(data[3]).toBeLessThan(255);
});
