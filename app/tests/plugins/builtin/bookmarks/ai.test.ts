import { describe, expect, it } from "vitest";
import { addProposals, pickedTags, summaryMark, withSummary, withoutSummary } from "../../../../src/plugins/builtin/bookmarks/ai";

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

describe("proposed tags", () => {
  it("collect the bookmarks each new name would go on, once each", () => {
    let proposals = addProposals(new Map(), 1, ["audio", "music"]);
    proposals = addProposals(proposals, 2, ["audio"]);
    proposals = addProposals(proposals, 2, ["audio"]);
    expect([...proposals]).toEqual([["audio", [1, 2]], ["music", [1]]]);
  });
});

describe("picked tags", () => {
  const offered = ["audio", "music", "shaders", "godot", "kenney", "vfx"];
  it("are the ones answered yes, at most four", () => {
    expect(pickedTags({ audio: true, music: false, shaders: "yes" }, offered)).toEqual(["audio"]);
    expect(pickedTags({ audio: true, music: true, shaders: true, godot: true }, [...offered, "a", "b", "c"])).toEqual(["audio", "music", "shaders", "godot"]);
  });
  it("are none when most tags got a yes", () => {
    expect(pickedTags(Object.fromEntries(offered.map((t) => [t, true])), offered)).toEqual([]);
  });
});
