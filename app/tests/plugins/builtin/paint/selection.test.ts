import { describe, expect, it } from "vitest";
import { placed, rectPoints, selectionRegions, unmoved, type Floating } from "../../../../src/plugins/builtin/paint/selection";

const floating = (place = unmoved()) => ({ origin: { x: 0, y: 0, w: 10, h: 4 }, place }) as Floating;
const rounded = (p: { x: number; y: number }) => ({ x: Math.round(p.x * 1000) / 1000, y: Math.round(p.y * 1000) / 1000 });

describe("paint selections", () => {
  it("snaps rectangles to whole pixels in pixel art", () => {
    expect(rectPoints({ x: 3.6, y: 4.2 }, { x: 1.2, y: 1.7 }, true)).toEqual([{ x: 1, y: 1 }, { x: 4, y: 1 }, { x: 4, y: 5 }, { x: 1, y: 5 }]);
  });

  it("measures the marquee without the feathered pixels", () => {
    for (const width of [9, 10]) {
      const regions = selectionRegions({ x0: 77, y0: 186, x1: 77 + width, y1: 187 }, 400, 300, 32);
      expect(regions?.outlineBounds).toEqual({ x: 77, y: 186, w: width, h: 1 });
      expect(regions?.bounds).toEqual({ x: 29, y: 138, w: width + 96, h: 97 });
    }
  });

  it("places lifted pixels scaled and turned about their center, then moved", () => {
    expect(placed(floating(), { x: 10, y: 4 })).toEqual({ x: 10, y: 4 });
    expect(placed(floating({ dx: 5, dy: 1, sx: 2, sy: 1, angle: 0 }), { x: 10, y: 0 })).toEqual({ x: 20, y: 1 });
    expect(rounded(placed(floating({ dx: 0, dy: 0, sx: 1, sy: 1, angle: Math.PI / 2 }), { x: 10, y: 2 }))).toEqual({ x: 5, y: 7 });
  });
});
