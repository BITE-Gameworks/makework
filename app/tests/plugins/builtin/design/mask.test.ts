import { describe, expect, it } from "vitest";
import { defaultProps, type DesignNode, type NodeKind } from "../../../../src/plugins/builtin/design/model";
import { maskShape } from "../../../../src/plugins/builtin/design/render";

const layer = (kind: NodeKind, x: number, y: number, width: number, height: number, rotation = 0): DesignNode => ({
  id: 1, parentId: null, name: kind, kind, z: 1, x, y, width, height, rotation, props: defaultProps(kind), url: null, thumb: null,
} as unknown as DesignNode);

// Applies an SVG matrix(a b c d e f) to a point.
function apply(transform: string, x: number, y: number): [number, number] {
  const [a, b, c, d, e, f] = transform.slice(7, -1).split(" ").map(Number);
  return [a * x + c * y + e, b * x + d * y + f];
}

describe("masks", () => {
  it("places the mask's outline in its parent", () => {
    const shape = maskShape(layer("rect", 10, 20, 30, 40));
    expect(apply(shape.transform, 0, 0)).toEqual([10, 20]);
    expect(apply(shape.transform, 30, 40)).toEqual([40, 60]);
  });

  it("places the mask's outline in a clipped layer's own coordinates, also when either is turned", () => {
    const mask = layer("ellipse", 0, 0, 100, 100);
    // A 40 by 20 layer turned 90 degrees around its center (60, 30): its top left corner sits at (70, 10) on the page.
    const clipped = layer("rect", 40, 20, 40, 20, 90);
    const [x, y] = apply(maskShape(mask, clipped).transform, 70, 10);
    expect(x).toBeCloseTo(0);
    expect(y).toBeCloseTo(0);
  });
});
