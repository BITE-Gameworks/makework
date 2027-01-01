import { describe, expect, it } from "vitest";
import { findIn, pageText, partsOf } from "../../src/viewers/pdfText";

const pieces = [{ str: "The quick ", hasEOL: false }, { str: "brown", hasEOL: true }, { str: "", hasEOL: false }, { str: "fox jumps", hasEOL: false }];

describe("finding text in a PDF", () => {
  const page = pageText(pieces);

  it("joins the pieces, a line's end counting as a space", () => {
    expect(page.text).toBe("The quick brown fox jumps");
    expect(page.starts).toEqual([0, 10, 16, 16]);
  });

  it("finds every place, in any case", () => {
    expect(findIn("Cat cat CAT", "cat")).toEqual([0, 4, 8]);
    expect(findIn(page.text, " BROWN fox ")).toEqual([10]);
    expect(findIn(page.text, "  ")).toEqual([]);
  });

  it("keeps places right after letters whose lower case is longer", () => {
    expect(findIn("\u0130\u0130 cat", "cat")).toEqual([3]);
  });

  it("gives the parts of the pieces a place covers", () => {
    expect(partsOf(page, pieces, 4, 9)).toEqual([{ piece: 0, start: 4, end: 9 }]);
    expect(partsOf(page, pieces, 10, 19)).toEqual([{ piece: 1, start: 0, end: 5 }, { piece: 3, start: 0, end: 3 }]);
  });
});
