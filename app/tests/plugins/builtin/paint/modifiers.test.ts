import { expect, it } from "vitest";
import { fluidDefaults } from "../../../../src/plugins/builtin/paint/fluid";
import { StrokeRenderer, defaultSettings, variedColor } from "../../../../src/plugins/builtin/paint/brushes";
import { shade } from "../../../../src/plugins/builtin/paint/impasto";
import { brushDefaults, keepsLiquidMoving, modifiers, modifyPixels, WashSettling } from "../../../../src/plugins/builtin/paint/modifiers";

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

it("lets wet paint keep moving through navigation but finishes before editing the layer", () => {
  for (const action of ["pan", "zoom-in", "zoom-out", "fit", "actual-size", "tool-hand"]) expect(keepsLiquidMoving(action)).toBe(true);
  expect(keepsLiquidMoving("clear-layer")).toBe(false);
  expect(keepsLiquidMoving("merge-down")).toBe(false);
});

it("depletes paint by distance and reloads on a new stroke", () => {
  const alpha: number[] = [];
  const ctx = { globalAlpha: 1, fillRect() { alpha.push(this.globalAlpha); } };
  const brush = { key: "pixel", name: "Pixel", settings: { ...defaultSettings, tip: "pixel-square" as const } };
  const options = { ...off, ...brushDefaults, reservoir: true, capacity: 2, dynamics: false, perDab: false, impasto: false };
  for (let n = 0; n < 2; n++) {
    const stroke = new StrokeRenderer(ctx as unknown as CanvasRenderingContext2D, brush, null, "#abcdef", 1, undefined, null, options);
    stroke.add({ x: 0, y: 0, pressure: 1 });
    stroke.add({ x: 2, y: 0, pressure: 1 });
  }
  expect(alpha).toEqual([1, 0.5, 0, 1, 0.5, 0]);
});

it("wraps hue and clamps brightness and saturation", () => {
  expect(variedColor("#ff0000", { hue: 1, saturation: 0, brightness: 0 }, () => 0)).toBe("#00ffff");
  expect(variedColor("#ffeedd", { hue: 0, saturation: 1, brightness: 1 }, () => 0)).toBe("#000000");
});

it("relights crossing ridges without changing pigment or alpha", () => {
  const pigment = new Uint8ClampedArray(36).fill(120);
  const height = new Float32Array([0, 1, 0, 1, 2, 1, 0, 1, 0]);
  const left = shade(pigment, height, 3, 180), right = shade(pigment, height, 3, 0);
  expect(left[12]).toBeGreaterThan(right[12]);
  expect(left[20]).toBeLessThan(right[20]);
  expect(left[16]).toBe(120);
  expect(right[15]).toBe(120);
  expect(pigment.every((v) => v === 120)).toBe(true);
});

it("uses a distinct icon for each modifier", () => {
  expect(new Set(modifiers.map((m) => m.icon)).size).toBe(modifiers.length);
});

it("finishes a visually settled wash and restarts the check when fresh paint arrives", () => {
  const settling = new WashSettling();
  const paint = new Uint8ClampedArray([200, 30, 20, 255]);
  for (let i = 0; i < 12; i++) expect(settling.settled(paint, pixel)).toBe(false);
  expect(settling.settled(paint, pixel)).toBe(true);
  settling.reset();
  expect(settling.settled(paint, pixel)).toBe(false);
  for (let i = 0; i < 40; i++) {
    paint[3]--;
    expect(settling.settled(paint, pixel)).toBe(false);
  }
  expect(settling.settled(paint, { ...pixel, x: 1 })).toBe(false);
});
