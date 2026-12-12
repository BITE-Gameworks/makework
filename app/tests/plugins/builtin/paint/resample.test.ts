import { describe, expect, it } from "vitest";
import { lanczos } from "../../../../src/plugins/builtin/paint/resample";

describe("lanczos", () => {
  it("keeps a flat color flat and leaves transparent pixels' color out", () => {
    const src = new Uint8ClampedArray(4 * 4 * 4);
    for (let i = 0; i < 16; i++) src.set(i % 2 ? [255, 0, 0, 0] : [10, 200, 30, 255], i * 4);
    const flat = new Uint8ClampedArray(2 * 2 * 4).fill(0).map((_, i) => (i % 4 === 3 ? 255 : 100));
    const big = new Uint8ClampedArray(8 * 8 * 4);
    lanczos(flat, 2, 2, big, 8, 8);
    expect(new Set(big)).toEqual(new Set([100, 255]));
    const out = new Uint8ClampedArray(8 * 8 * 4);
    lanczos(src, 4, 4, out, 8, 8);
    for (let i = 0; i < 64; i++) if (out[i * 4 + 3]! > 0) expect(out[i * 4]!).toBeLessThan(60);
  });
});
