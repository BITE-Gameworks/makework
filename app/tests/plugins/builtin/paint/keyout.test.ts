import { describe, expect, it } from "vitest";
import { lastOwn } from "../../../../src/plugins/builtin/paint/agentSkills";
import { adjustEdge, applyMask, edgeColor, keyOut, type Pixels } from "../../../../src/plugins/builtin/media/image/keyout";

// A green backdrop with a red square in the middle, and green inside the square at (4, 4).
function picture(): Pixels {
  const width = 9;
  const height = 9;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const inside = x >= 2 && x <= 6 && y >= 2 && y <= 6 && !(x === 4 && y === 4);
      data.set(inside ? [200, 30, 30, 255] : [0, 255, 0, 255], i);
    }
  return { data, width, height };
}
const alphaAt = (p: Pixels, x: number, y: number) => p.data[(y * p.width + x) * 4 + 3];

describe("removing a backdrop by its color", () => {
  it("finds the backdrop along the edges", () => {
    expect(edgeColor(picture())).toEqual([0, 255, 0]);
  });

  it("clears the backdrop and keeps the subject, with the same color inside it kept when going from the edges", () => {
    const p = picture();
    keyOut(p, { color: [0, 255, 0], tolerance: 10, softness: 10, fromEdges: true });
    expect(alphaAt(p, 0, 0)).toBe(0);
    expect(alphaAt(p, 3, 3)).toBe(255);
    expect(alphaAt(p, 4, 4)).toBe(255);
    const all = picture();
    keyOut(all, { color: [0, 255, 0], tolerance: 10, softness: 10, fromEdges: false });
    expect(alphaAt(all, 4, 4)).toBe(0);
  });

  it("takes the backdrop's share out of a mixed edge pixel", () => {
    const data = new Uint8ClampedArray([100, 155, 0, 255]);
    keyOut({ data, width: 1, height: 1 }, { color: [0, 255, 0], tolerance: 0, softness: 100, fromEdges: false });
    expect(data[3]).toBeGreaterThan(0);
    expect(data[3]).toBeLessThan(255);
    expect(data[1]).toBeLessThan(155);
  });
});

describe("keeping colors", () => {
  it("only fades a mixed pixel", () => {
    const data = new Uint8ClampedArray([100, 155, 0, 255]);
    keyOut({ data, width: 1, height: 1 }, { color: [0, 255, 0], tolerance: 0, softness: 100, fromEdges: false, keepColors: true });
    expect([...data.slice(0, 3)]).toEqual([100, 155, 0]);
    expect(data[3]).toBeLessThan(255);
  });
});

describe("taking back an agent's strokes", () => {
  it("takes its newest ones, and none from under someone else's", () => {
    const strokes = [{ id: 1, authorId: 5 }, { id: 2, authorId: 9 }, { id: 3, authorId: 5 }, { id: 4, authorId: 5 }];
    expect(lastOwn(strokes, 5, 1).map((s) => s.id)).toEqual([4]);
    expect(lastOwn(strokes, 5, 9).map((s) => s.id)).toEqual([4, 3]);
    expect(lastOwn(strokes, 9, 1)).toEqual([]);
  });
});

describe("a cut-out mask", () => {
  it("scales each pixel's alpha", () => {
    const data = new Uint8ClampedArray([1, 2, 3, 255, 1, 2, 3, 200]);
    applyMask({ data, width: 2, height: 1 }, new Uint8Array([0, 255]));
    expect([data[3], data[7]]).toEqual([0, 200]);
  });
});

describe("moving and softening the edge", () => {
  // A 9 by 9 clear picture with an opaque red 3 by 3 square in the middle.
  const square = (): Pixels => {
    const data = new Uint8ClampedArray(9 * 9 * 4);
    for (let y = 3; y <= 5; y++) for (let x = 3; x <= 5; x++) data.set([200, 30, 30, 255], (y * 9 + x) * 4);
    return { data, width: 9, height: 9 };
  };

  it("shrinks the subject by whole pixels", () => {
    const p = square();
    adjustEdge(p, { grow: -1, feather: 0 });
    expect([alphaAt(p, 3, 3), alphaAt(p, 4, 4)]).toEqual([0, 255]);
  });

  it("grows it with the color next to it", () => {
    const p = square();
    adjustEdge(p, { grow: 1, feather: 0 });
    expect(alphaAt(p, 2, 4)).toBe(255);
    expect(p.data[(4 * 9 + 2) * 4]).toBe(200);
    expect(alphaAt(p, 1, 4)).toBe(0);
  });

  it("fades the edge without making clear pixels show", () => {
    const p = square();
    adjustEdge(p, { grow: 0, feather: 1 });
    expect(alphaAt(p, 3, 4)).toBeLessThan(255);
    expect(alphaAt(p, 1, 4)).toBe(0);
  });
});
