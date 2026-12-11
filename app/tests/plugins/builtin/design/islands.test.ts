import { describe, expect, it } from "vitest";
import { findIslands } from "../../../../src/plugins/builtin/design/islands";

// A w x h picture with opaque pixels where `solid` says.
function picture(w: number, h: number, solid: (x: number, y: number) => boolean) {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (solid(x, y)) rgba[(y * w + x) * 4 + 3] = 255;
  return rgba;
}

describe("islands", () => {
  it("finds separate areas, joining corners that touch", () => {
    const rgba = picture(20, 10, (x, y) => (x < 5 && y < 5) || (x === 5 && y === 5) || (x >= 12 && x < 18 && y >= 2));
    const { labels, count } = findIslands(rgba, 20, 10);
    expect(count).toBe(2);
    expect(labels[0]).toBe(labels[5 * 20 + 5]);
    expect(labels[0]).not.toBe(labels[2 * 20 + 12]);
    expect(labels[9 * 20 + 9]).toBe(-1);
  });

  it("gives specks to the nearest island", () => {
    const rgba = picture(40, 30, (x, y) => (x < 10) || (x >= 30) || (x === 12 && y === 0));
    const { labels, count } = findIslands(rgba, 40, 30);
    expect(count).toBe(2);
    expect(labels[12]).toBe(labels[0]);
  });
});
