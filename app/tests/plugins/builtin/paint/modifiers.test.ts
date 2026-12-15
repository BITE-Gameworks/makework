import { expect, it } from "vitest";
import { fluidDefaults } from "../../../../src/plugins/builtin/paint/fluid";
import { modifyPixels } from "../../../../src/plugins/builtin/paint/modifiers";

const off = { ...fluidDefaults, mixStrength: 1, mix: false, wet: false, drip: false, canvas: false };
const pixel = { x: 0, y: 0, w: 1, h: 1 };

it("mixes blue and yellow toward green on painted areas only", () => {
  const data = new Uint8ClampedArray([0, 0, 255, 255, 0, 0, 255, 255]);
  modifyPixels(data, new Uint8ClampedArray([255, 255, 0, 255, 255, 255, 0, 0]), { ...pixel, w: 2 }, { ...off, mix: true });
  expect(data[1]).toBeGreaterThan(Math.max(data[0], data[2]));
  expect([...data.slice(4)]).toEqual([0, 0, 255, 255]);
});

it("anchors the weave to picture coordinates", () => {
  const data = new Uint8ClampedArray(8).fill(255), single = data.slice(4);
  modifyPixels(data, undefined, { ...pixel, w: 2 }, { ...off, canvas: true });
  modifyPixels(single, undefined, { ...pixel, x: 1 }, { ...off, canvas: true });
  expect(data[7]).toBe(single[3]);
  expect(data[3]).toBeLessThan(255);
});

it("leaves pigment and opacity alone at zero mixing and texture strength", () => {
  const data = new Uint8ClampedArray([10, 40, 220, 240]);
  const before = data.slice();
  modifyPixels(data, new Uint8ClampedArray([255, 200, 0, 255]), pixel, {
    ...off, mix: true, mixStrength: 0, canvas: true, textureStrength: 0,
  });
  expect(data).toEqual(before);
});
