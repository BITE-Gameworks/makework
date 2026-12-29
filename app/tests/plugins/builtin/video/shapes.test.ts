import { describe, expect, it } from "vitest";
import { placed, shapedSize } from "../../../../src/plugins/builtin/video/exporting";

describe("a video in another shape", () => {
  const wide = { width: 1920, height: 1080 };
  it("keeps the short side", () => {
    expect(shapedSize(wide, "tall")).toEqual({ width: 1080, height: 1920 });
    expect(shapedSize(wide, "square", 0.5)).toEqual({ width: 540, height: 540 });
    expect(shapedSize({ width: 1080, height: 1920 }, "wide")).toEqual(wide);
    expect(shapedSize({ width: 1281, height: 721 }, "timeline")).toEqual({ width: 1282, height: 722 });
  });
  it("shows all of the picture or covers the frame", () => {
    const tall = { width: 1080, height: 1920 };
    expect(placed(wide, tall, false)).toEqual({ x: 0, y: 656.25, w: 1080, h: 607.5 });
    expect(placed(wide, tall, true).h).toBeCloseTo(1920);
  });
});
