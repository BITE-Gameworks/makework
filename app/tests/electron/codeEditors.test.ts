// The code editor's windows: which one a request goes to, and what each hands its page.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createCodeEditors, projectOf, type CodeEditors } from "../../electron/codeEditors.js";
import { createCodeFolders, type CodeFolders } from "../../electron/codeFolders.js";

let root: string;
let folders: CodeFolders;
let editors: CodeEditors;
let windows: { id: number; folder: string | null; shown: number; told: number; closed: boolean }[];
let leaving: (place: { workspaceId: string; channelId: number }, id: number) => Promise<void>;
const file = (...parts: string[]) => path.join(root, ...parts);
const write = (...parts: string[]) => {
  mkdirSync(path.dirname(file(...parts)), { recursive: true });
  writeFileSync(file(...parts), parts.at(-1)!);
  return file(...parts);
};

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "mw-editors-")));
  folders = createCodeFolders({ file: file("state.json"), draftsDir: file("drafts"), trash: async () => {}, git: async () => "" });
  windows = [];
  leaving = async () => {};
  editors = createCodeEditors({
    folders, home: root, letGo: (place, id) => leaving(place, id), refuse: (at) => (at.includes("secret") ? "Not from here." : null),
    openWindow({ folder }) {
      const win = { id: windows.length + 1, folder, shown: 0, told: 0, closed: false };
      windows.push(win);
      return { id: win.id, show: () => void win.shown++, tell: () => void win.told++, close: () => { win.closed = true; editors.closed(win.id); } };
    },
  });
  write("game", "project.godot");
  write("game", "src", "a.gd");
  write("game", "src", "b.gd");
  write("loose", "note.txt");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("projectOf", () => {
  it("finds the folder that looks like a project, below the home folder", async () => {
    expect(await projectOf(file("game", "src", "a.gd"), root)).toBe(file("game"));
    write(".git", "HEAD");
    expect(await projectOf(file("loose", "note.txt"), root)).toBeNull();
  });
});

describe("the editor's windows", () => {
  it("opens one per folder, and later files in the one there is", async () => {
    await editors.open({ paths: [{ path: file("game") }, { path: file("game", "src", "a.gd"), line: 3, column: 2 }] });
    await editors.open({ paths: [{ path: file("game") }, { path: file("game", "src", "b.gd") }] });
    expect(windows).toMatchObject([{ folder: file("game"), shown: 1, told: 1 }]);
    await editors.connect(1, "w", 7);
    expect(await editors.take(1, "w", 7)).toEqual({ problems: [], files: [{ at: ["src", "a.gd"], line: 3, column: 2 }, { at: ["src", "b.gd"], line: undefined, column: undefined }] });
    expect((await editors.take(1, "w", 7)).files).toEqual([]);
  });

  it("finds a lone file's window, then the folder a channel has open, then its project", async () => {
    await editors.open({ paths: [{ path: file("game", "src", "a.gd") }] });
    expect(windows.map((win) => win.folder)).toEqual([file("game")]);
    await folders.openFolder("w", 1, file("loose"));
    await editors.open({ paths: [{ path: file("loose", "note.txt") }] });
    await editors.open({ paths: [{ path: file("game", "src", "b.gd") }] });
    expect(windows.map((win) => win.folder)).toEqual([file("game"), file("loose")]);
  });

  it("keeps two requests at once in one window", async () => {
    await Promise.all(["a.gd", "b.gd"].map((name) => editors.open({ paths: [{ path: file("game", "src", name) }] })));
    expect(windows).toHaveLength(1);
  });

  it("doesn't take a home folder reached through a link for a project", async () => {
    write(".git", "HEAD");
    symlinkSync(root, `${root}-link`);
    const linked = createCodeEditors({ folders, home: `${root}-link`, openWindow: ({ folder }) => {
      windows.push({ id: 1, folder, shown: 0, told: 0, closed: false });
      return { id: 1, show() {}, tell() {}, close() {} };
    } });
    await linked.open({ paths: [{ path: path.join(`${root}-link`, "loose", "note.txt") }] });
    rmSync(`${root}-link`);
    expect(windows.map((win) => win.folder)).toEqual([null]);
  });

  it("opens a file outside a project alone, and says what isn't there", async () => {
    await editors.open({ paths: [{ path: file("loose", "note.txt") }, { path: file("gone.txt") }, { path: file("secret.txt") }] });
    expect(windows.map((win) => win.folder)).toEqual([null]);
    await editors.connect(1, "own", 1);
    const { files, problems } = await editors.take(1, "own", 1);
    expect(files.map(({ at }) => typeof at)).toEqual(["number"]);
    expect(problems).toEqual(["gone.txt isn't there.", "Not from here."]);
  });

  it("gives other windows and channels nothing", async () => {
    await editors.open({ paths: [{ path: file("game", "src", "a.gd") }] });
    await editors.connect(1, "w", 7);
    expect((await editors.take(99, "w", 7)).files).toEqual([]);
    expect((await editors.take(1, "w", 8)).files).toEqual([]);
    expect((await editors.take(1, "w", 7)).files).toHaveLength(1);
  });

  it("names the channels its folder is open in", async () => {
    await folders.openFolder("w", 7, file("game"));
    await editors.open({ paths: [{ path: file("game") }] });
    expect(await editors.state(1)).toMatchObject({ project: { name: "game" }, openIn: [{ workspaceId: "w", channelId: 7 }] });
  });

  it("takes unsaved texts along to another channel, and leaves one alone that has another folder open", async () => {
    await editors.open({ paths: [{ path: file("game") }] });
    await editors.connect(1, "own", 1);
    await folders.saveDraft("own", 1, ["src", "a.gd"], "mine", null);
    await folders.openFolder("w", 8, file("loose"));
    await expect(editors.connect(1, "w", 8)).rejects.toThrow("another folder open");
    expect(folders.folder("w", 8)).toBe(file("loose"));
    await editors.connect(1, "w", 7);
    expect(await folders.drafts("own", 1)).toEqual([]);
    expect(await folders.drafts("w", 7)).toEqual([{ at: ["src", "a.gd"], text: "mine", version: null }]);
  });

  it("takes a channel out of the other windows before it shows it, with the texts they have unsaved", async () => {
    await folders.openFolder("w", 7, file("game"));
    await editors.open({ paths: [{ path: file("game") }] });
    const asked: unknown[] = [];
    leaving = async (place, id) => {
      asked.push([place, id, editors.places()]);
      // As a page does: on its way, not waited for.
      void folders.saveDraft("w", 7, ["src", "a.gd"], "typed just now", null);
    };
    await editors.connect(1, "w", 7);
    expect(asked).toEqual([[{ workspaceId: "w", channelId: 7 }, 1, []]]);
    expect(await folders.drafts("w", 7)).toMatchObject([{ at: ["src", "a.gd"], text: "typed just now" }]);
    expect(editors.places()).toEqual([{ workspaceId: "w", channelId: 7 }]);
    editors.closed(1);
    expect(editors.places()).toEqual([]);
  });

  it("leaves other windows alone for a channel it can't show, and goes on when they don't answer", async () => {
    await folders.openFolder("w", 8, file("loose"));
    await editors.open({ paths: [{ path: file("game") }] });
    let asked = 0;
    leaving = async () => {
      asked++;
      throw new Error("gone");
    };
    await expect(editors.connect(1, "w", 8)).rejects.toThrow("another folder open");
    expect(asked).toBe(0);
    await editors.connect(1, "w", 7);
    expect(asked).toBe(1);
    expect(folders.folder("w", 7)).toBe(file("game"));
  });

  it("asks for one channel at a time", async () => {
    await editors.open({ paths: [{ path: file("game") }, { path: file("loose") }] });
    const order: string[] = [];
    leaving = async ({ channelId }) => {
      order.push(`${channelId} asked`);
      await new Promise((r) => setTimeout(r, 5));
      order.push(`${channelId} gone`);
    };
    await Promise.all([editors.connect(1, "w", 7), editors.connect(2, "w", 8)]);
    expect(order).toEqual(["7 asked", "7 gone", "8 asked", "8 gone"]);
  });

  it("opens a picked folder in a window of its own, in place of an empty one", async () => {
    await editors.open({ paths: [] });
    await editors.pickedFolder(1, file("game"));
    expect(windows).toMatchObject([{ folder: null, closed: true }, { folder: file("game"), closed: false }]);
    await editors.pickedFolder(2, file("loose"));
    expect(windows).toMatchObject([{ closed: true }, { closed: false }, { folder: file("loose") }]);
  });
});
