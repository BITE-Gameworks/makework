import { describe, expect, it } from "vitest";
import { changelogProblems, docsProblems } from "../../scripts/release-check.mjs";

describe("release_check", () => {
  it("asks for a dated changelog with a list of changes", () => {
    expect(changelogProblems("1.3.0", undefined)).toHaveLength(1);
    expect(changelogProblems("1.3.0", "Socials.")).toHaveLength(2);
    expect(changelogProblems("1.3.0", "---\ndate: 2026-12-29\n---\n\nSocials.\n\n## New\n\n- Socials\n")).toEqual([]);
  });

  it("asks for a docs page for every kind of channel, by the page's own name", () => {
    expect(docsProblems(["chat", "git", "sear"], ["chat", "version-control"])).toEqual([]);
    expect(docsProblems(["chat", "socials"], ["chat"])).toEqual([expect.stringContaining("socials")]);
  });
});
