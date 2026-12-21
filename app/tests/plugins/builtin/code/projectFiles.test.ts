import { describe, expect, it, vi } from "vitest";
import type { CodeFile } from "../../../../src/plugins/builtin/code/data";
import type { CodeTree } from "../../../../src/plugins/builtin/code/tree";

// Stored content by hash; a hash missing here is a file whose content hasn't arrived on this device.
const stored = new Map<string, string>();
vi.mock("../../../../src/core/content", () => ({
  refHash: (hash: string) => hash,
  hasContent: async (hash: string) => stored.has(hash),
  contentBlob: async (hash: string) => new Blob([stored.get(hash) ?? ""]),
}));
vi.mock("../../../../src/core/desktop", () => ({ desktop: null }));
const { treeFiles } = await import("../../../../src/plugins/builtin/code/projectFiles");

let nextId = 1;
const entry = (name: string, parentId: number | null, text?: string): CodeFile => {
  const hash = text === undefined ? null : `hash-${nextId}`;
  if (hash) stored.set(hash, text!);
  return { id: nextId++, parentId, kind: text === undefined ? "folder" : "file", name, hash, size: text?.length ?? 0, language: null };
};

// A channel: tsconfig.json, src/ (main.ts, util.ts, deep/ (x.ts)), node_modules/ (pkg/ (index.d.ts)), and a file
// named with characters disks don't take.
function channel() {
  const files: CodeFile[] = [];
  const add = (name: string, parent: CodeFile | null, text?: string) => {
    const file = entry(name, parent?.id ?? null, text);
    files.push(file);
    return file;
  };
  add("tsconfig.json", null, "{}");
  const src = add("src", null);
  add("main.ts", src, "import { a } from \"./util\";");
  const util = add("util.ts", src, "export const a = 1;");
  const deep = add("deep", src);
  add("x.ts", deep, "export {};");
  const modules = add("node_modules", null);
  const pkg = add("pkg", modules);
  add("index.d.ts", pkg, "export declare const b: number;");
  add("what?.ts", null, "export {};");
  const ensured: (number | null)[] = [];
  const tree = {
    children: (id: number | null) => files.filter((file) => file.parentId === id),
    ensure: async (id: number | null) => void ensured.push(id),
  } as unknown as CodeTree;
  return { files, tree, ensured, src, util, add };
}

describe("a channel's files as TypeScript reads them on the web", () => {
  it("lists folders and reads files by their paths, spelled as the run folder spells them", async () => {
    const { tree, ensured, src } = channel();
    const loaded = await treeFiles(tree).load({
      list: [[], ["src"], ["missing"], ["tsconfig.json"]], deep: [],
      read: [["src", "util.ts"], ["what_.ts"], ["src"], ["src", "gone.ts"]],
    });
    expect(loaded.lists[""]).toEqual([
      { name: "tsconfig.json", dir: false }, { name: "src", dir: true }, { name: "node_modules", dir: true }, { name: "what_.ts", dir: false },
    ]);
    expect(loaded.lists.src?.map((each) => each.name)).toEqual(["main.ts", "util.ts", "deep"]);
    expect(loaded.lists.missing).toBeNull();
    expect(loaded.lists["tsconfig.json"]).toBeNull();
    expect(loaded.files).toEqual({ "src/util.ts": "export const a = 1;", "what_.ts": "export {};", src: null, "src/gone.ts": null });
    // Folders load as they are needed, never the whole tree.
    expect(ensured).toContain(src.id);
  });

  it("lists a folder's tree at once without going into installed packages", async () => {
    const { tree } = channel();
    const loaded = await treeFiles(tree).load({ list: [], deep: [[]], read: [] });
    expect(Object.keys(loaded.lists).sort()).toEqual(["", "src", "src/deep"]);
  });

  it("reads nothing for files whose content isn't on this device or is too big", async () => {
    const { tree, add } = channel();
    const away = add("away.ts", null, "export {};");
    stored.delete(away.hash!);
    const big = add("big.ts", null, "x");
    big.size = 9 * 1024 * 1024;
    const empty = add("empty.ts", null, "");
    empty.hash = null;
    const loaded = await treeFiles(tree).load({ list: [], deep: [], read: [["away.ts"], ["big.ts"], ["empty.ts"]] });
    expect(loaded.files).toEqual({ "away.ts": null, "big.ts": null, "empty.ts": "" });
  });

  it("names the files and folders it read that changed since", async () => {
    const { tree, util, add, src } = channel();
    const files = treeFiles(tree);
    await files.load({ list: [["src"]], deep: [], read: [["src", "util.ts"], ["src", "main.ts"]] });
    expect(files.changed()).toEqual([]);
    util.hash = "hash-new";
    expect(files.changed()).toEqual([["src", "util.ts"]]);
    add("more.ts", src, "export {};");
    expect(files.changed()).toEqual([["src"]]);
    // Each change is named once: what was read before it counts as read again only once it is.
    expect(files.changed()).toEqual([]);
  });
});
