import { describe, expect, it } from "vitest";
import { brokenAtSpace, pathsIn } from "../../../../src/plugins/builtin/code/terminalPaths";

const texts = (line: string) => pathsIn(line).map((p) => p.text);

describe("pathsIn", () => {
  it("finds paths without spaces, in order", () => {
    expect(texts("See ./out/shot.png, docs/README.md and /home/me/a.txt.")).toEqual(["./out/shot.png", "docs/README.md", "/home/me/a.txt"]);
    expect(texts("/src/a.config/b.test.ts:12")).toEqual(["/src/a.config/b.test.ts"]);
  });

  it("keeps the spaces of a path from the root or home folder", () => {
    const [found, ...others] = pathsIn("Saved to /home/me/My Work/App Dev/.temp/faces.png.");
    expect(found).toMatchObject({ index: 9, text: "/home/me/My Work/App Dev/.temp/faces.png" });
    expect(found.paths[0]).toBe("/home/me/My Work/App Dev/.temp/faces.png");
    expect(others).toEqual([]);
    expect(texts("~/My Pictures/a b.png and c.png")).toEqual(["~/My Pictures/a b.png", "c.png"]);
  });

  it("reads quoted paths and escaped spaces", () => {
    expect(texts('open "My Work/a.md" now')).toEqual(["My Work/a.md"]);
    expect(pathsIn("cat /tmp/My\\ Work/a.md")[0].paths[0]).toBe("/tmp/My Work/a.md");
  });

  it("offers the shorter path when the text before it may be prose or a command", () => {
    expect(pathsIn("/bin/cat docs/a.md")[0].paths).toEqual(["/bin/cat docs/a.md", "docs/a.md"]);
  });
});

describe("brokenAtSpace", () => {
  it("joins a path whose next word had no room, and nothing else", () => {
    expect(brokenAtSpace("  Picture: /home/me/My Work", "Dev/.temp/faces.png", 44)).toBe(true);
    expect(brokenAtSpace("  Picture: /home/me/My Work", "Dev/.temp/faces.png", 120)).toBe(false);
    expect(brokenAtSpace("  Wrote /home/me/notes.txt and", "docs/other/faces.png", 44)).toBe(false);
    expect(brokenAtSpace("  Looked in /home/me for a", "different reason entirely", 44)).toBe(false);
  });
});
