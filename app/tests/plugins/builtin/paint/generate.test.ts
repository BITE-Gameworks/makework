import { describe, expect, it } from "vitest";
import { familySide, generationSize } from "../../../../src/core/imageSizes";
import { workRegion } from "../../../../src/plugins/builtin/paint/generate";

describe("image generation in paint", () => {
  it("makes pictures at the model's area, in its steps, keeping the shape", () => {
    expect(generationSize(1000, 1000, familySide("sd1"))).toEqual({ width: 512, height: 512 });
    expect(generationSize(1920, 1080, familySide("sdxl"))).toEqual({ width: 1344, height: 768 });
    expect(generationSize(100, 4000, familySide(null))).toEqual({ width: 256, height: 2048 });
  });

  it("gives a masked part room around it, inside the picture", () => {
    expect(workRegion({ x: 100, y: 100, w: 200, h: 100 }, 1000, 1000)).toEqual({ x: 50, y: 50, w: 300, h: 200 });
    expect(workRegion({ x: 0, y: 0, w: 40, h: 40 }, 60, 60)).toEqual({ x: 0, y: 0, w: 60, h: 60 });
  });
});
