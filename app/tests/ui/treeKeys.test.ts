import { describe, expect, it } from "vitest";
import { rowAfterDelete, treeStep, typedRow, type TreeRow } from "../../src/ui/treeKeys";

// src            (open folder)
//   core         (closed folder)
//   index.ts
// README.md
// docs           (open folder, nothing inside shown)
const rows: TreeRow[] = [
  { level: 1, expanded: true },
  { level: 2, expanded: false },
  { level: 2 },
  { level: 1 },
  { level: 1, expanded: true },
];

describe("treeStep", () => {
  it("moves up and down, and stays at the ends", () => {
    expect(treeStep(rows, 1, "ArrowDown")).toEqual({ focus: 2 });
    expect(treeStep(rows, 1, "ArrowUp")).toEqual({ focus: 0 });
    expect(treeStep(rows, 0, "ArrowUp")).toEqual({ focus: 0 });
    expect(treeStep(rows, 4, "ArrowDown")).toEqual({ focus: 4 });
    expect(treeStep(rows, 2, "Home")).toEqual({ focus: 0 });
    expect(treeStep(rows, 2, "End")).toEqual({ focus: 4 });
  });

  it("opens a closed row with Right, then goes to its first child", () => {
    expect(treeStep(rows, 1, "ArrowRight")).toEqual({ toggle: true });
    expect(treeStep(rows, 0, "ArrowRight")).toEqual({ focus: 1 });
    // Open with nothing inside, and a row that can't open: stays.
    expect(treeStep(rows, 4, "ArrowRight")).toEqual({ focus: 4 });
    expect(treeStep(rows, 3, "ArrowRight")).toEqual({ focus: 3 });
  });

  it("closes an open row with Left, else goes to the parent", () => {
    expect(treeStep(rows, 0, "ArrowLeft")).toEqual({ toggle: true });
    expect(treeStep(rows, 2, "ArrowLeft")).toEqual({ focus: 0 });
    expect(treeStep(rows, 1, "ArrowLeft")).toEqual({ focus: 0 });
    // At the top with nothing to close: stays.
    expect(treeStep(rows, 3, "ArrowLeft")).toEqual({ focus: 3 });
  });

  it("activates with Enter or Space and renames with F2", () => {
    expect(treeStep(rows, 2, "Enter")).toEqual({ activate: true });
    expect(treeStep(rows, 2, " ")).toEqual({ activate: true });
    expect(treeStep(rows, 2, "F2")).toEqual({ rename: true });
  });

  it("leaves other keys and unknown rows alone", () => {
    expect(treeStep(rows, 2, "Delete")).toBeNull();
    expect(treeStep(rows, 2, "a")).toBeNull();
    expect(treeStep(rows, -1, "ArrowDown")).toBeNull();
    expect(treeStep([], 0, "ArrowDown")).toBeNull();
  });
});

describe("typedRow", () => {
  const names = ["art", "assets", "Main.cs", "map.json", "README.md"];

  it("goes to the next name with the letter, again and around the end", () => {
    expect(typedRow(names, 0, "a")).toBe(1);
    expect(typedRow(names, 1, "a")).toBe(0);
    expect(typedRow(names, 1, "aa")).toBe(0);
    expect(typedRow(names, 3, "r")).toBe(4);
  });

  it("stays on a name while more letters fit it, and ignores case", () => {
    expect(typedRow(names, 0, "m")).toBe(2);
    expect(typedRow(names, 2, "ma")).toBe(2);
    expect(typedRow(names, 2, "map")).toBe(3);
    expect(typedRow(names, 4, "MAIN")).toBe(2);
  });

  it("finds nothing when no name starts so", () => {
    expect(typedRow(names, 0, "z")).toBeNull();
    expect(typedRow([], 0, "a")).toBeNull();
  });
});

describe("rowAfterDelete", () => {
  // src, core, index.ts, README.md, docs
  const levels = rows.map((row) => row.level);

  it("is the next row that stays, else the one before", () => {
    expect(rowAfterDelete(levels, 0)).toBe(3);
    expect(rowAfterDelete(levels, 1)).toBe(2);
    expect(rowAfterDelete(levels, 4)).toBe(3);
    expect(rowAfterDelete([1], 0)).toBeNull();
    expect(rowAfterDelete([1, 2, 2], 0)).toBeNull();
  });
});
