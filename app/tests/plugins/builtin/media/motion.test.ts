import { expect, it } from "vitest";
import { createTracker, grayOf, motionBetween, steadied } from "../../../../src/plugins/builtin/media/video/motion";

const width = 320, height = 180;
const still = { dx: 0, dy: 0, angle: 0, scale: 1 };

function picture({ dx, dy, angle, scale } = still) {
  const data = new Uint8ClampedArray(width * height);
  const c = Math.cos(angle) / scale, s = Math.sin(angle) / scale;
  for (let i = 0; i < data.length; i++) {
    const u = i % width - width / 2 - dx, v = Math.floor(i / width) - height / 2 - dy;
    const x = c * u + s * v, y = c * v - s * u;
    data[i] = 128 + 55 * Math.sin(x * 0.51 + Math.sin(y * 0.7)) + 42 * Math.cos(y * 0.39 + Math.cos(x * 0.8))
      + 30 * Math.sin(0.003 * x * y + 0.4 * x);
  }
  return { width, height, data };
}

it("converts pixels and ignores alpha", () => {
  expect([...grayOf(new Uint8ClampedArray([255, 255, 255, 0, 0, 0, 0, 255]), 2, 1).data]).toEqual([255, 0]);
});

it("fits subpixel movement with rotation, scale and foreground occlusion", () => {
  const expected = { dx: 3.35, dy: -2.6, angle: 0.032, scale: 1.023 };
  const next = picture(expected);
  next.data.fill(0, 0, 40 * width);
  const result = motionBetween(picture(), next);
  expect(Math.abs(result.dx - expected.dx)).toBeLessThan(0.3);
  expect(Math.abs(result.dy - expected.dy)).toBeLessThan(0.3);
  expect(Math.abs(result.angle - expected.angle)).toBeLessThan(Math.PI / 900);
  expect(Math.abs(result.scale - expected.scale)).toBeLessThan(0.005);
});

it("holds the last position while occluded", () => {
  const tracker = createTracker(picture(), { x: 150, y: 90 }, { w: 24, h: 24 });
  const found = tracker.next(picture({ ...still, dx: 4.3, dy: -1.6 }));
  expect(Math.abs(found.x - 154.3)).toBeLessThan(0.3);
  expect(Math.abs(found.y - 88.4)).toBeLessThan(0.3);
  const blank = picture();
  blank.data.fill(128);
  expect(tracker.next(blank)).toEqual({ ...found, score: 0 });
  expect(motionBetween(blank, blank)).toEqual(still);
});

it("smooths alternating jitter and crops only when needed", () => {
  const motions = Array.from({ length: 30 }, (_, i) => ({ ...still, dx: i % 2 ? -6 : 6 }));
  const { corrections, zoom } = steadied(motions, 6, { width, height });
  expect(corrections).toHaveLength(31);
  const path = corrections.map((m, i) => m.dx + (i % 2 ? 6 : 0));
  expect(Math.max(...path) - Math.min(...path)).toBeLessThan(1);
  expect(zoom).toBeCloseTo(width / (width - 2 * Math.max(...corrections.map(m => Math.abs(m.dx)))), 8);
  expect(steadied([still, still], 5, { width, height }).zoom).toBe(1);
});
