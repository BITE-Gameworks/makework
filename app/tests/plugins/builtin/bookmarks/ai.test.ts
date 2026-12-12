import { describe, expect, it } from "vitest";
import { summaryMark, withSummary, withoutSummary } from "../../../../src/plugins/builtin/bookmarks/ai";

describe("bookmark summaries", () => {
  it("go at the top of the note and replace an earlier one", () => {
    expect(withSummary("", "A tool.")).toBe(`${summaryMark} A tool.`);
    const once = withSummary("My own words.", "A tool.");
    expect(once).toBe(`${summaryMark} A tool.\n\nMy own words.`);
    expect(withSummary(once, "A better tool.")).toBe(`${summaryMark} A better tool.\n\nMy own words.`);
    expect(withoutSummary(once)).toBe("My own words.");
    expect(withoutSummary("Plain note.")).toBe("Plain note.");
  });
});
