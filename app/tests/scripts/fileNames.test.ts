// Windows and macOS ignore case in file names, so there `./metrics` also finds `Metrics.tsx`.
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";

// Paths that are the same but for case. Code files count without their extension, as imports leave it out.
function clashes(paths: string[]): string[][] {
  const byName = new Map<string, Set<string>>();
  for (const path of paths) {
    const parts = path.replace(/(\.d)?\.[cm]?[jt]sx?$/, "").split("/");
    parts.forEach((_, i) => {
      const name = parts.slice(0, i + 1).join("/");
      const key = name.toLowerCase();
      byName.set(key, (byName.get(key) ?? new Set()).add(name));
    });
  }
  return [...byName.values()].filter((names) => names.size > 1).map((names) => [...names]);
}

describe("file names", () => {
  it("finds files and folders that differ only in case", () => {
    expect(clashes(["a/Metrics.tsx", "a/metrics.ts"])).toEqual([["a/Metrics", "a/metrics"]]);
    expect(clashes(["Socials/a.ts", "socials/b.ts"])).toEqual([["Socials", "socials"]]);
    expect(clashes(["a/data.ts", "a/data.css", "b/Data.ts", "a/data.test.ts"])).toEqual([]);
  });

  it("has none in the repository", () => {
    const files = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", ":/"], { encoding: "utf8", maxBuffer: 64 << 20 });
    expect(clashes(files.split("\0").filter(Boolean))).toEqual([]);
  });
});
