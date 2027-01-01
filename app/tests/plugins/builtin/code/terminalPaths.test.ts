import { describe, expect, it } from "vitest";
import { brokenAtSpace, logicalLine, pathsIn, pathsOnScreen } from "../../../../src/plugins/builtin/code/terminalPaths";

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

describe("pathsOnScreen", () => {
  // `rows` as the terminal has them; those in `wrapped` go on from the row above. Counts how often rows are read.
  function screen(rows: string[], { cols = 40, top = 0, shown = rows.length, wrapped = (_y: number): boolean => false } = {}) {
    let reads = 0;
    const getLine = (y: number) => (rows[y] === undefined ? undefined : {
      isWrapped: wrapped(y), translateToString: () => { reads++; return rows[y].padEnd(cols); },
    });
    return { term: { cols, rows: shown, buffer: { active: { viewportY: top, getLine } } }, reads: () => reads };
  }
  const wrap = (text: string, cols: number) => text.match(new RegExp(`.{1,${cols}}`, "g"))!;
  const found = (term: Parameters<typeof pathsOnScreen>[0]) => [...new Set([...pathsOnScreen(term)].map((p) => p.text))];

  it("finds the paths of every row, also one the terminal wrapped", () => {
    expect(found(screen(["Wrote out/a.png", "and /home/me/a-rather-long-folder/another", "-one/b.png", "docs/c.md"], { wrapped: (y) => y === 2 }).term))
      .toEqual(["out/a.png", "/home/me/a-rather-long-folder/another-one/b.png", "docs/c.md"]);
  });

  it("reads each row of a line longer than the screen a few times at most", () => {
    const cols = 200, shown = 60;
    const rows = wrap("sed -n 1,20p src/plugins/builtin/code/terminals.ts; ".repeat(1200), cols);
    const long = screen(rows, { cols, shown, top: rows.length - shown, wrapped: (y) => y > 0 });
    expect(found(long.term)).toContain("src/plugins/builtin/code/terminals.ts");
    expect(long.reads()).toBeLessThan(shown * 4);
  });

  it("finds a path in every part of a long wrapped line", () => {
    const names = Array.from({ length: 60 }, (_, i) => `out/picture-number-${i}.png`);
    const rows = wrap(names.join(" , "), 40);
    const all = found(screen(rows, { wrapped: (y) => y > 0 }).term);
    expect(names.filter((name) => !all.includes(name))).toEqual([]);
  });

  it("gives a link's cells within a long line", () => {
    const rows = wrap(`${"x ".repeat(400)}out/a.png`, 40);
    const { term } = screen(rows, { wrapped: (y) => y > 0 });
    const { text, cells } = logicalLine(term, rows.length);
    expect(cells[text.indexOf("out/a.png")]).toEqual({ x: 1, y: rows.length });
  });
});
