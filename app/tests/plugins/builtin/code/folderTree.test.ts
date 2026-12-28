import { createRoot } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFolderTree, type FolderTree } from "../../../../src/plugins/builtin/code/folderTree";

type Entries = { [name: string]: Entries | string };
const disposers: (() => void)[] = [];
afterEach(() => disposers.splice(0).forEach((dispose) => dispose()));

function open(disk: Entries, unsaved = new Set<number>(), hasRoot = true) {
  const at = (path: string[]) => path.reduce<Entries | string | undefined>((folder, name) => (typeof folder === "object" ? folder[name] : undefined), disk);
  const asked: string[][] = [];
  const tree = createRoot((dispose) => {
    disposers.push(dispose);
    return createFolderTree({
      hasRoot, keep: (id) => unsaved.has(id),
      list: async (folders) => folders.map((folder) => {
        asked.push(folder);
        const entries = at(folder);
        return typeof entries === "object" ? Object.entries(entries).map(([name, entry]) => ({ name, dir: typeof entry === "object" })) : null;
      }),
    });
  });
  return { tree, asked };
}
const names = (tree: FolderTree, folder: number | null) => tree.children(folder).map((file) => file.name);

describe("the tree of an open folder", () => {
  it("reads a folder when it is opened, folders first", async () => {
    const { tree, asked } = open({ "b.ts": "", src: { "a.ts": "" }, "A.md": "" });
    await vi.waitFor(() => expect(tree.loaded).toBe(true));
    expect(names(tree, null)).toEqual(["src", "A.md", "b.ts"]);
    expect(asked).toEqual([[]]);
    await tree.ensure(tree.idAt(["src"]));
    expect(names(tree, tree.idAt(["src"]))).toEqual(["a.ts"]);
  });

  it("shows what changed on disk and keeps the entries that didn't as they are", async () => {
    const disk: Entries = { src: { "a.ts": "", "b.ts": "" } };
    const { tree } = open(disk);
    const src = tree.idAt(["src"]);
    await tree.reveal([tree.idAt(["src", "a.ts"])]);
    const [a, before] = [tree.file(tree.idAt(["src", "a.ts"])), tree.changes()];
    await tree.refresh();
    expect(tree.changes()).toBe(before);
    disk.src = { "a.ts": "", "c.ts": "" };
    await tree.refresh([src]);
    expect(names(tree, src)).toEqual(["a.ts", "c.ts"]);
    expect(tree.file(tree.idAt(["src", "a.ts"]))).toBe(a);
    delete disk.src;
    await tree.refresh();
    expect([tree.file(src), tree.children(null)]).toEqual([undefined, []]);
  });

  it("keeps the numbers of a renamed folder and all in it", async () => {
    const disk: Entries = { src: { lib: { "a.ts": "" } }, docs: {} };
    const { tree } = open(disk);
    const a = tree.idAt(["src", "lib", "a.ts"]);
    expect(await tree.reveal([a])).toEqual(new Set([a]));
    disk.docs = { code: disk.src };
    delete disk.src;
    await tree.moved(["src"], ["docs", "code"]);
    expect(tree.placeOf(a)).toEqual(["docs", "code", "lib", "a.ts"]);
    expect(names(tree, null)).toEqual(["docs"]);
    expect(names(tree, tree.idAt(["docs"]))).toEqual(["code"]);
    expect(tree.file(a)?.name).toBe("a.ts");
  });

  it("keeps a deleted file while its text is unsaved", async () => {
    const disk: Entries = { "a.ts": "" };
    const unsaved = new Set<number>();
    const { tree } = open(disk, unsaved);
    await vi.waitFor(() => expect(tree.loaded).toBe(true));
    const a = tree.idAt(["a.ts"]);
    unsaved.add(a);
    delete disk["a.ts"];
    await tree.refresh();
    expect([tree.file(a)?.name, tree.children(null)]).toEqual(["a.ts", []]);
    unsaved.delete(a);
    tree.release(a);
    expect(tree.file(a)).toBeUndefined();
  });

  it("says when the folder itself is gone, and shows it again once it is back", async () => {
    let there = false;
    const tree = createRoot((dispose) => {
      disposers.push(dispose);
      return createFolderTree({ hasRoot: true, keep: () => false, list: async (folders) => folders.map(() => (there ? [{ name: "a.ts", dir: false }] : null)) });
    });
    await vi.waitFor(() => expect(String(tree.error)).toContain("isn't there any more"));
    there = true;
    await tree.refresh();
    expect([tree.error, names(tree, null)]).toEqual([undefined, ["a.ts"]]);
  });

  it("lists files opened alone only while no folder is open", async () => {
    const file = { id: 3, path: "/tmp/note.txt", name: "note.txt", shown: "/tmp/note.txt" };
    const { tree } = open({}, new Set(), false);
    tree.setAlone([file]);
    expect(tree.loaded).toBe(true);
    expect(names(tree, null)).toEqual(["note.txt"]);
    expect(tree.placeOf(tree.idOfAlone(3))).toBe(3);
    tree.setAlone([]);
    expect(tree.children(null)).toEqual([]);
    const withFolder = open({ "a.ts": "" }).tree;
    withFolder.setAlone([file]);
    await vi.waitFor(() => expect(withFolder.loaded).toBe(true));
    expect(names(withFolder, null)).toEqual(["a.ts"]);
    expect(withFolder.file(withFolder.idOfAlone(3))?.name).toBe("note.txt");
  });
});
