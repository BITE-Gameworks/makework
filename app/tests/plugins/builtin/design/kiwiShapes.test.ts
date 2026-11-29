import { describe, expect, it } from "vitest";
import { combineShapes, strokeShape } from "../../../../src/plugins/builtin/design/kiwiShapes";
import { pathBounds, type SubPath } from "../../../../src/plugins/builtin/design/vector";

const square = (x: number, y: number, size: number): SubPath[] => [{
  closed: true, points: [{ x, y }, { x: x + size, y }, { x: x + size, y: y + size }, { x, y: y + size }],
}];

describe("pasted booleans", () => {
  it("subtracts, unites and intersects in order", () => {
    expect(pathBounds(combineShapes("SUBTRACT", [square(0, 0, 10), square(5, 0, 10)]))).toEqual({ left: 0, top: 0, right: 5, bottom: 10 });
    expect(pathBounds(combineShapes("UNION", [square(0, 0, 10), square(5, 0, 10)]))).toMatchObject({ left: 0, right: 15 });
    expect(pathBounds(combineShapes("INTERSECT", [square(0, 0, 10), square(5, 0, 10), square(0, 0, 7)]))).toMatchObject({ left: 5, right: 7 });
  });

  it("outlines a stroke where it sits on the edge", () => {
    const stroke = (align: "inside" | "outside" | "center") => pathBounds(strokeShape(square(0, 0, 10), { width: 2, align, dash: [], cap: "butt" }))!;
    expect(stroke("center").left).toBeCloseTo(-1);
    expect(stroke("inside").left).toBeCloseTo(0);
    expect(stroke("outside").right).toBeCloseTo(12);
  });

  it("cuts dashes out of a stroke", () => {
    const line: SubPath[] = [{ closed: false, points: [{ x: 0, y: 0 }, { x: 100, y: 0 }] }];
    expect(strokeShape(line, { width: 2, align: "center", dash: [10, 10], cap: "butt" })).toHaveLength(5);
  });

  it("gives nothing without parts", () => {
    expect(combineShapes("UNION", [[], []])).toEqual([]);
  });
});
