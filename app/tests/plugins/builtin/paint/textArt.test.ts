import { describe, expect, it } from "vitest";
import { bent } from "../../../../src/plugins/builtin/paint/textArt";
import { along } from "../../../../src/plugins/builtin/media/image/gradient";

describe("bent text", () => {
  it("goes all the way round at full arc", () => {
    const left = bent("arc", 1, 100, 20, -50, 0);
    const right = bent("arc", 1, 100, 20, 50, 0);
    expect(left[4]).toBeCloseTo(right[4]);
    expect(left[5]).toBeCloseTo(right[5]);
  });
  it("keeps the middle in place and lowers or raises the ends", () => {
    expect(bent("arc", 0.25, 100, 20, 0, 0).slice(4)).toEqual([0, 0]);
    expect(bent("arc", 0.25, 100, 20, 50, 0)[5]).toBeGreaterThan(0);
    expect(bent("arc", -0.25, 100, 20, 50, 0)[5]).toBeLessThan(0);
  });
});

describe("gradient kinds", () => {
  const at = (kind: "mirror" | "cone", x: number, y: number) => along(kind, { x: 0, y: 0 }, { x: 10, y: 0 }, { x, y });
  it("goes both ways, or around the start", () => {
    expect(at("mirror", -5, 3)).toBeCloseTo(0.5);
    expect(at("cone", 0, 5)).toBeCloseTo(0.25);
    expect(at("cone", 0, -5)).toBeCloseTo(0.75);
  });
});
