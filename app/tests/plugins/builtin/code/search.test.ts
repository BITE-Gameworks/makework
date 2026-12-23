import { describe, expect, it, vi } from "vitest";
import type { CodeFile } from "../../../../src/plugins/builtin/code/data";

const stored = new Map<string, Blob>();
vi.mock("../../../../src/core/content", () => ({
  refHash: (url: string | null) => (url?.startsWith("mwc:") ? url.slice(4) : null),
  storedBlob: async (hash: string) => stored.get(hash) ?? null,
}));

const { findNames, folderHits, markRuns, nameIndex, searchStore } = await import("../../../../src/plugins/builtin/code/search");

const file = (id: number, name: string, hash: string | null = null): CodeFile =>
  ({ id, parentId: null, kind: "file", name, hash, size: 10, language: null });

describe("find in files in the web app", () => {
  it("searches kept content, the open file's newest text, and counts files that aren't here", async () => {
    stored.set("a", new Blob(["let needle"]));
    stored.set("bin", new Blob(["needle\0"]));
    const files = [file(1, "a.ts", "mwc:a"), file(2, "open.ts", "mwc:gone"), file(3, "far.ts", "mwc:far"), file(4, "b.bin", "mwc:bin")];
    const found = await searchStore(files, "Needle", (id) => (id === 2 ? "needle needle" : null), () => {}, () => false);
    expect(found?.hits.map((hit) => [hit.file.id, hit.offset])).toEqual([[1, 4], [2, 0], [2, 7]]);
    expect(found?.missing).toBe(1);
  });

  it("gives nothing once cancelled", async () => {
    stored.set("a", new Blob(["needle"]));
    expect(await searchStore([file(1, "a.ts", "mwc:a")], "needle", () => null, () => {}, () => true)).toBeNull();
  });
});

describe("find in files on desktop", () => {
  it("maps run folder hits to files and puts the open file's newest text in place of its copy on disk", () => {
    const a = file(1, "a.ts");
    const open = file(2, "open.ts");
    const hit = { offset: 0, length: 6, line: 1, before: "", match: "needle", after: "" };
    const files = new Map([["a.ts", a], ["open.ts", open]]);
    const hits = folderHits(
      [{ path: ["a.ts"], ...hit }, { path: ["open.ts"], ...hit }, { path: ["gone.ts"], ...hit }],
      (path) => files.get(path.join("/")), { file: open, path: ["open.ts"], text: "x needle" }, "Needle",
    );
    expect(hits.map((found) => [found.file.id, found.offset])).toEqual([[2, 2], [1, 0]]);
  });
});

describe("search by file name", () => {
  const entry = (id: number, name: string, parentId: number | null, kind: CodeFile["kind"] = "file"): CodeFile =>
    ({ id, parentId, kind, name, hash: null, size: 0, language: null });
  const tree = [
    entry(1, "src", null, "folder"), entry(2, "ui", 1, "folder"), entry(3, "core", 1, "folder"),
    entry(10, "Button.tsx", 2), entry(11, "ButtonGroup.tsx", 2), entry(12, "button.css", null),
    entry(13, "buttons.ts", 3), entry(14, "README.md", null), entry(15, "ui.ts", 3),
  ];
  const paths = (query: string) => findNames(nameIndex(tree), query).hits.map((hit) => hit.path);

  it("knows each file's path and leaves out folders and files under folders that aren't loaded", () => {
    const index = nameIndex([...tree, entry(20, "lost.ts", 99)]);
    expect(index.map((e) => e.path)).toEqual([
      "src/ui/Button.tsx", "src/ui/ButtonGroup.tsx", "button.css", "src/core/buttons.ts", "README.md", "src/core/ui.ts",
    ]);
    expect(index[0].nameAt).toBe("src/ui/".length);
    expect(nameIndex([entry(1, "a", 2, "folder"), entry(2, "b", 1, "folder"), entry(3, "c.ts", 1)])).toEqual([]);
  });

  it("puts the exact name first, then names that start with the text, hold it, then paths and loose letters", () => {
    expect(paths("button.css")).toEqual(["button.css"]);
    expect(paths("BUTTON")).toEqual(["button.css", "src/ui/Button.tsx", "src/core/buttons.ts", "src/ui/ButtonGroup.tsx"]);
    expect(paths("group")).toEqual(["src/ui/ButtonGroup.tsx"]);
    expect(paths("ui/")).toEqual(["src/ui/Button.tsx", "src/ui/ButtonGroup.tsx"]);
    expect(paths("uibtn")).toEqual(["src/ui/Button.tsx", "src/ui/ButtonGroup.tsx"]);
    expect(paths("src\\core ui")).toEqual(["src/core/ui.ts"]);
    expect(paths("zzz")).toEqual([]);
    expect(paths("  ")).toEqual([]);
  });

  it("marks the matched letters, in the name where it can", () => {
    const [button] = findNames(nameIndex(tree), "uibtn").hits;
    expect(button.marks).toEqual([4, 5, 7, 10, 12]);
    expect(markRuns(button.path.slice(button.nameAt), button.nameAt, button.marks)).toEqual([
      { text: "B", marked: true }, { text: "ut", marked: false }, { text: "t", marked: true }, { text: "o", marked: false },
      { text: "n", marked: true }, { text: ".tsx", marked: false },
    ]);
  });

  it("gives the best few and counts the rest", () => {
    const found = findNames(nameIndex(tree), "s", 2);
    expect(found.hits).toHaveLength(2);
    expect(found.total).toBe(5);
  });
});
