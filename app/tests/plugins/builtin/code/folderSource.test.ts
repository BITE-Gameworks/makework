// Files opened in place in the code view (folderSource.ts), over the desktop app's own module on a temporary folder.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRoot } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCodeFolders, type CodeFolders } from "../../../../electron/codeFolders.js";
import type { CodeDisk } from "../../../../src/core/desktopTypes";
import { createFolderSource, type Opened } from "../../../../src/plugins/builtin/code/folderSource";
import type { CodeText, DiskSource } from "../../../../src/plugins/builtin/code/source";

vi.stubGlobal("window", { addEventListener: () => {}, removeEventListener: () => {} });

let dir: string, project: string, folders: CodeFolders, errors: unknown[];
const disposers: (() => void)[] = [];
const at = (name: string) => path.join(project, name);
const onDisk = (name: string) => readFileSync(at(name), "utf8");

// The view on the channel, as after opening it: `leave` closes the view.
async function view(): Promise<{ source: DiskSource; tabs: number[]; leave(): void }> {
  const opened = (await folders.opened("w", 1)) as Opened;
  let leave!: () => void;
  const source = createRoot((dispose) => {
    disposers.push((leave = dispose));
    return createFolderSource({
      disk: folders as unknown as CodeDisk, workspaceId: "w", channelId: 1, place: "w:1", opened: () => opened, onError: (error) => errors.push(error),
    });
  });
  return { source, tabs: await source.ready, leave };
}
const show = async (source: DiskSource, name: string) => {
  const id = source.idAt(name.split("/"));
  await source.tree.reveal([id]);
  const opened = await source.openText(source.tree.file(id)!, () => false, () => {});
  if (typeof opened !== "object") throw new Error(opened);
  return { id, text: opened.text, readOnly: opened.readOnly };
};
const type = (text: CodeText, added: string) => text.ytext.insert(text.ytext.length, added);
const read = (text: CodeText) => text.ytext.toString();

beforeEach(async () => {
  dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), "mw-source-")));
  project = path.join(dir, "project");
  mkdirSync(path.join(project, "src"), { recursive: true });
  writeFileSync(at("src/a.ts"), "one\r\n");
  writeFileSync(at("b.ts"), "b\n");
  errors = [];
  folders = createCodeFolders({
    file: path.join(dir, "folders.json"), draftsDir: path.join(dir, "drafts"), trash: async (file) => rmSync(file, { recursive: true }),
    git: async () => { throw new Error("Not a repository."); },
  });
  await folders.openFolder("w", 1, project);
});
afterEach(async () => {
  disposers.splice(0).forEach((dispose) => dispose());
  await new Promise((resolve) => setTimeout(resolve, 20));
  rmSync(dir, { recursive: true, force: true });
  expect(errors).toEqual([]);
});

describe("editing files in place", () => {
  it("changes the disk only when the person saves", async () => {
    const { source } = await view();
    const { id, text } = await show(source, "src/a.ts");
    expect([read(text), source.dirty(id)]).toEqual(["one\n", false]);
    type(text, "two\n");
    expect([source.dirty(id), source.dirtyIds(), onDisk("src/a.ts")]).toEqual([true, [id], "one\r\n"]);
    expect(await source.save(id)).toBe("saved");
    expect([source.dirty(id), onDisk("src/a.ts")]).toEqual([false, "one\r\ntwo\r\n"]);
    // Typing it away again leaves nothing to save.
    type(text, "x");
    text.ytext.delete(text.ytext.length - 1, 1);
    expect(source.dirty(id)).toBe(false);
  });

  it("keeps unsaved text over tab switches and restarts", async () => {
    const first = await view();
    const { id, text } = await show(first.source, "src/a.ts");
    type(text, "two\n");
    await text.close();
    expect(read((await show(first.source, "src/a.ts")).text)).toBe("one\ntwo\n");
    first.leave();
    await vi.waitFor(async () => expect(await folders.drafts("w", 1)).toHaveLength(1));

    const { source, tabs } = await view();
    const again = await show(source, "src/a.ts");
    expect([tabs, read(again.text), source.dirty(again.id)]).toEqual([[again.id], "one\ntwo\n", true]);
    expect(onDisk("src/a.ts")).toBe("one\r\n");
    expect(await source.save(again.id)).toBe("saved");
    expect(onDisk("src/a.ts")).toBe("one\r\ntwo\r\n");
    expect(await folders.drafts("w", 1)).toEqual([]);
    expect(id).toBeGreaterThan(0);
  });

  it("gives the same text again until it is closed, also once it is saved", async () => {
    const { source } = await view();
    const { id, text } = await show(source, "src/a.ts");
    type(text, "two\n");
    await show(source, "b.ts");
    expect(await source.save(id)).toBe("saved");
    expect((await show(source, "src/a.ts")).text.ytext).toBe(text.ytext);
    await text.close();
    const again = await show(source, "src/a.ts");
    expect(again.text.ytext).not.toBe(text.ytext);
    expect(read(again.text)).toBe("one\ntwo\n");
  });
});

describe("a file changed outside", () => {
  it("shows at once while nothing is unsaved", async () => {
    const { source } = await view();
    const { id, text } = await show(source, "b.ts");
    writeFileSync(at("b.ts"), "b\nmore\n");
    await source.diskChanged([{ path: ["b.ts"], type: "changed" }]);
    expect([read(text), source.dirty(id)]).toEqual(["b\nmore\n", false]);
    writeFileSync(at("b.ts"), "less\n");
    await source.diskChanged();
    expect(read(text)).toBe("less\n");
  });

  it("isn't written over, and the unsaved text stays until the person picks one", async () => {
    const { source } = await view();
    const { id, text } = await show(source, "b.ts");
    type(text, "mine\n");
    writeFileSync(at("b.ts"), "theirs\n");
    await source.diskChanged([{ path: ["b.ts"], type: "changed" }]);
    expect(read(text)).toBe("b\nmine\n");
    expect(await source.save(id)).toBe("changed");
    expect(onDisk("b.ts")).toBe("theirs\n");
    await source.reload(id);
    expect([read(text), source.dirty(id)]).toEqual(["theirs\n", false]);
    type(text, "mine\n");
    writeFileSync(at("b.ts"), "theirs again\n");
    expect(await source.save(id)).toBe("changed");
    expect(await source.save(id, true)).toBe("saved");
    expect(onDisk("b.ts")).toBe("theirs\nmine\n");
  });

  it("can be saved again after it was deleted", async () => {
    const { source } = await view();
    const { id, text } = await show(source, "b.ts");
    type(text, "mine\n");
    rmSync(at("b.ts"));
    await source.diskChanged([{ path: ["b.ts"], type: "deleted" }]);
    expect(source.tree.file(id)?.name).toBe("b.ts");
    expect(await source.save(id)).toBe("gone");
    expect(await source.save(id, true)).toBe("saved");
    expect([onDisk("b.ts"), source.tree.children(null).map((file) => file.name)]).toEqual(["b\nmine\n", ["src", "b.ts"]]);
  });
});

describe("files and folders", () => {
  it("are renamed on disk with their unsaved text, and back", async () => {
    const { source } = await view();
    const { id, text } = await show(source, "src/a.ts");
    type(text, "two\n");
    const step = await source.rename(source.tree.file(source.idAt(["src"]))!, "code");
    expect([source.pathOf(source.tree.file(id)!), source.dirty(id), existsSync(at("src"))]).toEqual([["code", "a.ts"], true, false]);
    expect(await source.save(id)).toBe("saved");
    expect(onDisk("code/a.ts")).toBe("one\r\ntwo\r\n");
    await step.undo();
    expect(onDisk("src/a.ts")).toBe("one\r\ntwo\r\n");
  });

  it("are deleted with their unsaved text", async () => {
    const { source } = await view();
    const { id, text } = await show(source, "src/a.ts");
    type(text, "two\n");
    expect(await source.remove(source.tree.file(source.idAt(["src"]))!)).toBeNull();
    expect([source.tree.file(id), source.dirtyIds(), existsSync(at("src"))]).toEqual([undefined, [], false]);
    expect(await folders.drafts("w", 1)).toEqual([]);
  });

  it("are copied as they are on disk, under a free name, and undone", async () => {
    const { source } = await view();
    const { id, text } = await show(source, "b.ts");
    type(text, "mine\n");
    const step = await source.copy(source.tree.file(id)!, null);
    expect([onDisk("b (copy).ts"), source.tree.file(step.id)?.name, source.dirty(step.id)]).toEqual(["b\n", "b (copy).ts", false]);
    // Into a folder that isn't loaded yet, where the name is free.
    const src = source.idAt(["src"]);
    const inside = await source.copy(source.tree.file(id)!, src);
    expect([onDisk("src/b.ts"), source.tree.file(inside.id)?.parentId]).toEqual(["b\n", src]);
    await source.copy(source.tree.file(src)!, null);
    expect([onDisk("src (copy)/a.ts"), onDisk("src (copy)/b.ts")]).toEqual(["one\r\n", "b\n"]);
    await step.undo();
    expect([existsSync(at("b (copy).ts")), source.tree.file(step.id), source.dirty(id)]).toEqual([false, undefined, true]);
    await step.redo();
    expect(onDisk("b (copy).ts")).toBe("b\n");
  });

  it("aren't touched by an undo step once another folder is open", async () => {
    const { source } = await view();
    const step = await source.rename(source.tree.file((await show(source, "b.ts")).id)!, "c.ts");
    mkdirSync(path.join(dir, "other"));
    writeFileSync(path.join(dir, "other", "c.ts"), "other");
    await folders.openFolder("w", 1, path.join(dir, "other"));
    await expect(step.undo()).rejects.toThrow("isn't open here any more");
    expect(readFileSync(path.join(dir, "other", "c.ts"), "utf8")).toBe("other");
  });
});

it("doesn't carry unsaved text into another folder", async () => {
  const { source, leave } = await view();
  type((await show(source, "b.ts")).text, "mine\n");
  mkdirSync(path.join(dir, "other"));
  writeFileSync(path.join(dir, "other", "b.ts"), "other");
  await source.whileLeaving(async () => {
    await folders.openFolder("w", 1, path.join(dir, "other"));
    leave();
  });
  expect((await view()).tabs).toEqual([]);
});

it("opens a file alone, in a tab of its own, and saves it", async () => {
  writeFileSync(path.join(dir, "note.txt"), "note");
  await folders.openFile("w", 1, path.join(dir, "note.txt"));
  const { source, tabs } = await view();
  const file = source.tree.file(tabs[0])!;
  expect(source.alone(file)).toMatchObject({ path: path.join(dir, "note.txt") });
  const opened = await source.openText(file, () => false, () => {});
  if (typeof opened !== "object") throw new Error(opened);
  type(opened.text, "!");
  expect(await source.save(file.id)).toBe("saved");
  expect(readFileSync(path.join(dir, "note.txt"), "utf8")).toBe("note!");
});

it("leaves the files a fix changes unsaved", async () => {
  const { source } = await view();
  const { id } = await show(source, "b.ts");
  const fix = { file: source.tree.file(id)!, base: "b\n", edits: [{ range: { start: { line: 0, character: 1 }, end: { line: 0, character: 1 } }, newText: "c" }] };
  await expect(source.prepareFix([{ ...fix, base: "older\n" }])).rejects.toThrow("changed meanwhile");
  await (await source.prepareFix([fix]))();
  expect([source.dirty(id), onDisk("b.ts")]).toEqual([true, "b\n"]);
  expect(await source.exchangeText(fix.file, "bc\n", "b\n")).toBe("b\n");
  expect(source.dirty(id)).toBe(false);
});
