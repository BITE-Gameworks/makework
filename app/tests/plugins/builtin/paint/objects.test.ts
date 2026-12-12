import { describe, expect, it } from "vitest";
import { boxCorners, matrixOf, parseObject, refitted, resizedBy, shapeFrom, through, toBox, type ShapeObject } from "../../../../src/plugins/builtin/paint/objects";
import { wrapped } from "../../../../src/plugins/builtin/paint/textArt";

const shape = (extra: Partial<ShapeObject> = {}): ShapeObject => ({
  type: "shape", ...shapeFrom("rect", { x: 10, y: 20 }, { x: 50, y: 40 }), color: "#000000", second: "#ffffff",
  style: { width: 2, fill: true, outline: false, opacity: 1, corners: 4, twoColors: false }, ...extra,
});

describe("editable objects", () => {
  it("takes points into a turned, flipped box and back", () => {
    const o = shape({ angle: 0.7, flipX: true });
    const size = { w: o.w, h: o.h };
    const back = toBox(o, size, through(matrixOf(o, size), { x: 7, y: 3 }));
    expect(back.x).toBeCloseTo(7);
    expect(back.y).toBeCloseTo(3);
  });

  it("resizes from a corner with the opposite one staying, also when turned", () => {
    const o = shape({ angle: 0.5 });
    const next = resizedBy(o, { x: 1, y: 1 }, { x: 80, y: 30 }, false) as ShapeObject;
    expect([next.w, next.h]).toEqual([80, 30]);
    const [before, after] = [boxCorners(o)[0]!, boxCorners(next)[0]!];
    expect(after.x).toBeCloseTo(before.x);
    expect(after.y).toBeCloseTo(before.y);
  });

  it("follows a picture that is scaled or moved", () => {
    const o = refitted(shape(), { x: 2, y: 2 }, { x: 5, y: 0 }) as ShapeObject;
    expect([o.x, o.y, o.w, o.h, o.style.width]).toEqual([25, 40, 80, 40, 4]);
  });

  it("reads nothing from what isn't an object", () => {
    expect(parseObject("")).toBeNull();
    expect(parseObject("{broken")).toBeNull();
    expect(parseObject('{"type":"other"}')).toBeNull();
    expect(parseObject(JSON.stringify(shape()))).toEqual(shape());
  });
});

describe("wrapping text", () => {
  const widthOf = (s: string) => s.length;
  it("breaks between words, and inside a word longer than the box", () => {
    expect(wrapped("one two three", 8, widthOf)).toEqual(["one two", "three"]);
    expect(wrapped("abcdefgh ij", 4, widthOf)).toEqual(["abcd", "efgh", "ij"]);
    expect(wrapped("a\n\nb", 4, widthOf)).toEqual(["a", "", "b"]);
    expect(wrapped("one two three", null, widthOf)).toEqual(["one two three"]);
  });
});
