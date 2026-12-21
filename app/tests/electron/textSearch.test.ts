import { describe, expect, it } from "vitest";
import { findIn } from "../../electron/textSearch.js";

describe("findIn", () => {
  it("finds every hit with its line and the text around it", () => {
    const text = "one\nTwo two\nthree";
    expect(findIn(text, "two")).toEqual([
      { offset: 4, length: 3, line: 2, before: "", match: "Two", after: " two" },
      { offset: 8, length: 3, line: 2, before: "Two ", match: "two", after: "" },
    ]);
    expect(findIn(text, "three").map((hit) => hit.line)).toEqual([3]);
  });

  it("stops at the room left and finds nothing for an empty needle", () => {
    expect(findIn("aaaa", "a", 2)).toHaveLength(2);
    expect(findIn("abc", "")).toEqual([]);
  });
});
