import { describe, expect, it } from "vitest";
import { placedPicture, withVersion, boxCorners, matrixOf, parseObject, refitted, resizedBy, shapeFrom, through, toBox, type ShapeObject } from "../../../../src/plugins/builtin/paint/objects";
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

describe("placed pictures", () => {
  const file = { name: "Logo", url: "mwc:1", link: { channelId: 1, itemId: 2, locked: false } };
  it("fit the picture they are placed in, around the point", () => {
    expect(placedPicture(file, { w: 400, h: 200 }, { w: 200, h: 200 }, { x: 100, y: 100 })).toMatchObject({ x: 0, y: 50, w: 200, h: 100 });
    expect(placedPicture(file, { w: 20, h: 10 }, { w: 200, h: 200 }, { x: 50, y: 50 })).toMatchObject({ x: 40, y: 45, w: 20, h: 10 });
  });
  it("keep their place when the file has a larger version or other proportions", () => {
    const o = placedPicture(file, { w: 100, h: 50 }, { w: 200, h: 200 }, { x: 100, y: 100 });
    expect(withVersion(o, "mwc:2", { w: 100, h: 50 }, { w: 400, h: 200 })).toEqual({ ...o, url: "mwc:2" });
    expect(withVersion(o, "mwc:2", { w: 100, h: 50 }, { w: 100, h: 100 })).toMatchObject({ x: 50, y: 50, w: 100, h: 100 });
  });
  it("are read back from a layer", () => {
    const o = placedPicture(file, { w: 10, h: 10 }, { w: 20, h: 20 }, { x: 10, y: 10 });
    expect(parseObject(JSON.stringify(o))).toEqual(o);
  });
});
