import { describe, expect, it } from "vitest";
import { bestMask, ortWasm, rgbOf, samFiles, samMaskSide, samPixels, samSide } from "../../src/core/segment";

describe("Segment Anything", () => {
  it("normalizes a picture into the encoder's channels", () => {
    const rgb = new Uint8Array(samSide * samSide * 3).fill(255);
    const pixels = samPixels(rgb, 3);
    expect(pixels.length).toBe(3 * samSide * samSide);
    expect(pixels[0]).toBeCloseTo((1 - 0.485) / 0.229, 4);
    expect(pixels[2 * samSide * samSide]).toBeCloseTo((1 - 0.406) / 0.225, 4);
  });

  it("drops alpha to send less", () => {
    expect([...rgbOf(new Uint8Array([1, 2, 3, 255, 4, 5, 6, 0]))]).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("takes the mask the decoder scores best, as likelihoods", () => {
    const area = samMaskSide * samMaskSide;
    const masks = new Float32Array(3 * area);
    masks.fill(-10, 0, area);
    masks.fill(10, area, 2 * area);
    const mask = bestMask(new Float32Array([0.2, 0.9, 0.5]), masks);
    expect(mask[0]).toBe(255);
    expect(bestMask(new Float32Array([0.9, 0.2, 0.5]), masks)[0]).toBe(0);
  });

  it("downloads only pinned, checked files", () => {
    for (const f of samFiles("int8", ortWasm.cpu)) {
      expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(f.url).toMatch(/onnxruntime-web@\d|\/resolve\/[0-9a-f]{40}\//);
    }
  });
});
