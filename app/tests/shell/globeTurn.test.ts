import { geoOrthographic } from "d3-geo";
import { describe, expect, it } from "vitest";
import { dragTurn, type Rotation } from "../../src/shell/globeTurn";

// The globe's radius is 1 and its center 0, 0; d3's y goes down.
const projectionAt = (rotation: Rotation) => geoOrthographic().scale(1).translate([0, 0]).rotate(rotation);

const rotations: Rotation[] = [[0, 0, 0], [-10, -30, 0], [120, 85, 30], [-170, -89, -100], [40, 60, 170]];
const drags: [[number, number], [number, number]][] = [[[0, 0], [0.1, 0.2]], [[0.5, -0.3], [0.45, 0.4]], [[-0.6, 0.6], [0.2, -0.1]]];

describe("dragTurn", () => {
  it("keeps the place under the pointer, also near and over the poles", () => {
    for (const rotation of rotations) {
      for (const [from, to] of drags) {
        const place = projectionAt(rotation).invert!([from[0], -from[1]])!;
        const [x, y] = projectionAt(dragTurn(rotation, from, to))(place)!;
        expect(x).toBeCloseTo(to[0], 5);
        expect(-y).toBeCloseTo(to[1], 5);
      }
    }
  });

  it("turns on past a pole", () => {
    let rotation: Rotation = [0, 0, 0];
    for (let i = 0; i < 12; i++) rotation = dragTurn(rotation, [0, 0.1], [0, -0.1]);
    // Straight up by more than 90 degrees: the far side, upside down.
    expect(Math.abs(rotation[2])).toBeCloseTo(180, 3);
  });

  it("turns by the distance moved beside the globe, and not at all without a move", () => {
    const [lambda, phi] = dragTurn([0, 0, 0], [1.2, 0], [1.3, 0]);
    expect(lambda).toBeCloseTo((0.1 * 180) / Math.PI, 5);
    expect(phi).toBeCloseTo(0, 5);
    expect(dragTurn([5, 6, 7], [1.2, 0], [1.2, 0])).toEqual([5, 6, 7]);
  });
});
