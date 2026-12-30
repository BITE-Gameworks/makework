import { describe, expect, it } from "vitest";
// @ts-expect-error plain JS script without types
import { nextVersion, releasedBefore } from "../../scripts/bump_version.mjs";

describe("bump_version", () => {
  it("raises one number and resets those to its right", () => {
    expect(nextVersion("1.2.7", "patch")).toBe("1.2.8");
    expect(nextVersion("1.2.7", "minor")).toBe("1.3.0");
    expect(nextVersion("1.2.7", "major")).toBe("2.0.0");
  });

  it("refuses anything else", () => {
    expect(() => nextVersion("1.2.7", "huge")).toThrow("major or minor");
    expect(() => nextVersion("1.2", "minor")).toThrow("first.second.third");
  });

  it("tells whether a version was released before a commit", () => {
    const tags = "aaa\trefs/tags/v1.3.0\nbbb\trefs/tags/node-v1.3.1\nccc\trefs/tags/v1.3.2\nddd\trefs/tags/v1.3.2^{}\n";
    expect(releasedBefore("1.3.0", tags, "eee")).toBe(true);
    expect(releasedBefore("1.3.0", tags, "aaa")).toBe(false);
    expect(releasedBefore("1.3.1", tags, "eee")).toBe(true);
    expect(releasedBefore("1.3.2", tags, "ddd")).toBe(false);
    expect(releasedBefore("1.4.0", tags, "eee")).toBe(false);
    expect(releasedBefore("1.3", tags, "eee")).toBe(false);
  });
});
