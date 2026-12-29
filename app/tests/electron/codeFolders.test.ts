// Folders and files of this computer opened in place in code channels (electron/codeFolders.js), on temporary folders
// and a real git.
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createCodeFolders, type CodeFolders } from "../../electron/codeFolders.js";
import { homeTrash } from "../../electron/homeTrash.js";

const windows = process.platform === "win32";
let dir: string, project: string, folders: CodeFolders, trashed: string[];
const git = async (cwd: string, args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
const at = (...segments: string[]) => path.join(project, ...segments);
const put = (name: string, content: string | Buffer) => {
  mkdirSync(path.dirname(at(name)), { recursive: true });
  writeFileSync(at(name), content);
};
const make = (refuse?: (picked: string) => string | null) => createCodeFolders({
  file: path.join(dir, "app", "code-folders.json"), draftsDir: path.join(dir, "app", "drafts"), git, refuse,
  trash: async (file) => { trashed.push(file); rmSync(file, { recursive: true }); },
});
const read = async (...segments: string[]) => (await folders.readText("w", 1, segments))!;

beforeEach(async () => {
  dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), "mw-open-")));
  project = path.join(dir, "project");
  trashed = [];
  mkdirSync(project);
  put("src/main.ts", "let a = 1;\n");
  folders = make();
  await folders.openFolder("w", 1, project);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("what a channel has open", () => {
  it("is kept per channel, also when the app starts again", async () => {
    writeFileSync(path.join(dir, "note.txt"), "hi");
    expect(await folders.openFile("w", 1, path.join(dir, "note.txt"))).toBe(1);
    const again = make();
    expect(again.folder("w", 1)).toBe(project);
    expect(again.folder("w", 2)).toBeNull();
    expect(await again.opened("w", 1)).toMatchObject({ folder: { name: "project", gone: false }, files: [{ id: 1, name: "note.txt", gone: false }] });
    await again.closeFolder("w", 1);
    expect(again.folder("w", 1)).toBeNull();
    expect((await again.opened("w", 1)).files).toHaveLength(1);
    await again.closeFile("w", 1, 1);
    expect(await make().opened("w", 1)).toEqual({ folder: null, files: [] });
  });

  it("opens a file of the open folder in the folder, and says when a folder is gone or can't be opened", async () => {
    expect(await folders.openFile("w", 1, at("src/main.ts"))).toEqual(["src", "main.ts"]);
    rmSync(project, { recursive: true });
    expect((await folders.opened("w", 1)).folder).toMatchObject({ gone: true });
    await expect(folders.create("w", 1, ["a.ts"], false)).rejects.toThrow("isn't there any more");
    await expect(make(() => "Not here.").openFolder("w", 1, dir)).rejects.toThrow("Not here.");
  });
});

describe("saving", () => {
  it("writes over what was read, and nothing over a file that changed or went since", async () => {
    const { text, version } = await read("src", "main.ts");
    expect(text).toBe("let a = 1;\n");
    const saved = await folders.writeText("w", 1, ["src", "main.ts"], "let a = 2;\n", { version });
    expect(saved).toEqual({ saved: true, version: (await read("src", "main.ts")).version });
    put("src/main.ts", "someone else's\n");
    expect(await folders.writeText("w", 1, ["src", "main.ts"], "mine\n", { version })).toEqual({ saved: false, reason: "changed" });
    expect(readFileSync(at("src/main.ts"), "utf8")).toBe("someone else's\n");
    expect(await folders.writeText("w", 1, ["src", "main.ts"], "mine\n", { version, force: true })).toMatchObject({ saved: true });
    rmSync(at("src/main.ts"));
    expect(await folders.writeText("w", 1, ["src", "main.ts"], "mine\n", { version })).toEqual({ saved: false, reason: "gone" });
    expect(existsSync(at("src/main.ts"))).toBe(false);
  });

  it("keeps line ends, the byte order mark, permissions and links to the file", async () => {
    put("win.txt", "\uFEFFone\r\ntwo\r\n");
    if (!windows) {
      chmodSync(at("win.txt"), 0o755);
      linkSync(at("win.txt"), at("same.txt"));
    }
    const { text, version } = await read("win.txt");
    expect(text).toBe("one\ntwo\n");
    await folders.writeText("w", 1, ["win.txt"], "one\n2\n", { version });
    expect(readFileSync(at("win.txt"), "utf8")).toBe("\uFEFFone\r\n2\r\n");
    if (windows) return;
    expect(statSync(at("win.txt")).mode & 0o777).toBe(0o755);
    expect(readFileSync(at("same.txt"), "utf8")).toBe("\uFEFFone\r\n2\r\n");
  });

  it("refuses files it would damage: other encodings can only be read, binary and big ones not at all", async () => {
    put("latin.txt", Buffer.from([0x63, 0x61, 0x66, 0xe9]));
    put("image.bin", Buffer.from([1, 0, 2]));
    put("big.txt", "x".repeat(1024 * 1024 + 1));
    const latin = await read("latin.txt");
    expect(latin).toMatchObject({ text: "café", readOnly: expect.stringContaining("UTF-8") });
    await expect(folders.writeText("w", 1, ["latin.txt"], "x", { version: latin.version })).rejects.toThrow("UTF-8");
    expect([await folders.readText("w", 1, ["image.bin"]), await folders.readText("w", 1, ["big.txt"])]).toEqual([null, null]);
    expect([...(await folders.readBytes("w", 1, ["image.bin"]))!]).toEqual([1, 0, 2]);
  });
});

describe("the open folder's edge", () => {
  it("is never left by a path, and Git's own files stay closed", async () => {
    writeFileSync(path.join(dir, "secret.txt"), "secret");
    put(".git/config", "[core]");
    for (const segments of [["..", "secret.txt"], ["src/../../secret.txt"], ["src", ""], [".git", "config"], [".GIT", "config"]])
      await expect(folders.readText("w", 1, segments)).rejects.toThrow();
    await expect(folders.create("w", 1, [".git", "hooks"], true)).rejects.toThrow("Git's own files");
    await expect(folders.trash("w", 1, [])).rejects.toThrow();
    await expect(folders.move("w", 1, ["src"], ["..", "src"])).rejects.toThrow();
    expect(await folders.list("w", 1, [[], [".git"]])).toEqual([[{ name: "src", dir: true }], null]);
    expect(trashed).toEqual([]);
  });

  it.skipIf(windows)("isn't left through a link: what lies outside can be read, not changed", async () => {
    mkdirSync(path.join(dir, "other"));
    writeFileSync(path.join(dir, "other", "lib.ts"), "outside");
    symlinkSync(path.join(dir, "other"), at("linked"));
    symlinkSync(path.join(dir, "other", "lib.ts"), at("lib.ts"));
    for (const segments of [["linked", "lib.ts"], ["lib.ts"]]) {
      const { text, version, readOnly } = await read(...segments);
      expect([text, readOnly]).toEqual(["outside", "This file is outside the open folder."]);
      await expect(folders.writeText("w", 1, segments, "x", { version, force: true })).rejects.toThrow("outside the open folder");
    }
    await expect(folders.create("w", 1, ["linked", "new.ts"], false)).rejects.toThrow("outside");
    await expect(folders.trash("w", 1, ["linked", "lib.ts"])).rejects.toThrow("outside");
    await expect(folders.move("w", 1, ["src", "main.ts"], ["linked", "main.ts"])).rejects.toThrow("outside");
    // The link itself is the folder's own.
    await folders.trash("w", 1, ["linked"]);
    expect(trashed).toEqual([at("linked")]);
    expect(readFileSync(path.join(dir, "other", "lib.ts"), "utf8")).toBe("outside");
  });
});

it("makes and moves files without ever taking a name that is there", async () => {
  await folders.create("w", 1, ["src", "new.ts"], false);
  await folders.create("w", 1, ["lib"], true);
  await expect(folders.create("w", 1, ["src", "main.ts"], false)).rejects.toThrow("already there");
  await expect(folders.move("w", 1, ["src", "new.ts"], ["src", "main.ts"])).rejects.toThrow("already there");
  expect(readFileSync(at("src/main.ts"), "utf8")).toBe("let a = 1;\n");
  await folders.move("w", 1, ["src", "main.ts"], ["lib", "main.ts"]);
  expect(readFileSync(at("lib/main.ts"), "utf8")).toBe("let a = 1;\n");
  await expect(folders.move("w", 1, ["lib"], ["lib", "lib"])).rejects.toThrow("into itself");
});

describe("copying", () => {
  it("copies a file, and a folder with everything in it", async () => {
    put("src/lib/deep.ts", "deep");
    await folders.copy("w", 1, ["src", "main.ts"], ["src", "main (copy).ts"]);
    await folders.copy("w", 1, ["src"], ["src (copy)"]);
    expect(readFileSync(at("src/main (copy).ts"), "utf8")).toBe("let a = 1;\n");
    expect(readFileSync(at("src (copy)/lib/deep.ts"), "utf8")).toBe("deep");
    expect(readFileSync(at("src (copy)/main (copy).ts"), "utf8")).toBe("let a = 1;\n");
    expect(existsSync(at("src/main.ts"))).toBe(true);
  });

  it("never takes a name that is there, and never copies a folder into itself", async () => {
    put("b.ts", "b");
    put("lib/own.ts", "own");
    await expect(folders.copy("w", 1, ["src", "main.ts"], ["b.ts"])).rejects.toThrow("already there");
    await expect(folders.copy("w", 1, ["src"], ["lib"])).rejects.toThrow("already there");
    expect([readFileSync(at("b.ts"), "utf8"), existsSync(at("lib/main.ts")), existsSync(at("lib/own.ts"))]).toEqual(["b", false, true]);
    await expect(folders.copy("w", 1, ["src"], ["src", "src"])).rejects.toThrow("into itself");
    expect(existsSync(at("src/src"))).toBe(false);
    await expect(folders.copy("w", 1, ["gone.ts"], ["new.ts"])).rejects.toThrow("isn't there any more");
  });

  it("stays in the open folder", async () => {
    writeFileSync(path.join(dir, "secret.txt"), "secret");
    await expect(folders.copy("w", 1, ["..", "secret.txt"], ["secret.txt"])).rejects.toThrow();
    await expect(folders.copy("w", 1, ["src"], ["..", "src"])).rejects.toThrow();
    put(".git/config", "[core]");
    await expect(folders.copy("w", 1, [".git"], ["git"])).rejects.toThrow("Git's own files");
  });

  it.skipIf(windows)("copies links as links, so nothing from outside the folder comes in", async () => {
    mkdirSync(path.join(dir, "other"));
    writeFileSync(path.join(dir, "other", "lib.ts"), "outside");
    symlinkSync(path.join(dir, "other"), at("src/linked"));
    symlinkSync("main.ts", at("src/short.ts"));
    await folders.copy("w", 1, ["src"], ["copy"]);
    await folders.copy("w", 1, ["src", "short.ts"], ["src", "short (copy).ts"]);
    expect(lstatSync(at("copy/linked")).isSymbolicLink()).toBe(true);
    expect([readlinkSync(at("copy/short.ts")), readlinkSync(at("src/short (copy).ts"))]).toEqual(["main.ts", "main.ts"]);
  });
});

describe("the files a search looks at", () => {
  const names = async () => (await folders.files("w", 1)).map((segments) => segments.join("/")).sort();
  const repo = (folder: string) => execFileSync("git", ["init", "-q"], { cwd: folder });

  it("are the ones git doesn't ignore, tracked or not, also in a repository inside", async () => {
    repo(project);
    put(".gitignore", "dist/\n");
    put("dist/out.js", "");
    put("inner/a.ts", "");
    repo(at("inner"));
    execFileSync("git", ["add", ".gitignore"], { cwd: project });
    expect(await names()).toEqual([".gitignore", "inner/a.ts", "src/main.ts"]);
  });

  it("are all but installed packages outside a repository", async () => {
    put("node_modules/lib/index.js", "");
    put("dist/out.js", "");
    expect(await names()).toEqual(["dist/out.js", "src/main.ts"]);
  });
});

describe("unsaved texts", () => {
  const drafts = async (from = folders) => (await from.drafts("w", 1)).map(({ at: place, text }) => [place, text]);

  it("are kept until they are saved, and follow a rename of the folder they are in", async () => {
    const { version } = await read("src", "main.ts");
    await folders.saveDraft("w", 1, ["src", "main.ts"], "half", version);
    expect(await drafts(make())).toEqual([[["src", "main.ts"], "half"]]);
    expect(await folders.drafts("w", 2)).toEqual([]);
    expect(readFileSync(at("src/main.ts"), "utf8")).toBe("let a = 1;\n");
    await folders.move("w", 1, ["src"], ["code"]);
    expect(await drafts()).toEqual([[["code", "main.ts"], "half"]]);
    await folders.writeText("w", 1, ["code", "main.ts"], "whole", { version });
    expect(await drafts()).toEqual([]);
  });

  it("go with the folder when it is closed, and with a file that is deleted", async () => {
    await folders.saveDraft("w", 1, ["src", "main.ts"], "half", null);
    await folders.trash("w", 1, ["src"]);
    expect(await drafts()).toEqual([]);
    put("b.ts", "");
    await folders.saveDraft("w", 1, ["b.ts"], "half", null);
    await folders.closeFolder("w", 1);
    await folders.openFolder("w", 1, project);
    expect(await drafts()).toEqual([]);
  });
});

it.skipIf(windows)("moves a file to the home folder's trash with where it was, under a free name", async () => {
  const now = new Date(2026, 11, 28, 9, 5, 7);
  put("a b.ts", "one");
  expect(await homeTrash(at("a b.ts"), dir, now)).toBe(path.join(dir, ".local/share/Trash/files/a b.ts"));
  put("a b.ts", "two");
  const second = await homeTrash(at("a b.ts"), dir, now);
  expect([path.basename(second), readFileSync(second, "utf8"), existsSync(at("a b.ts"))]).toEqual(["a b (2).ts", "two", false]);
  expect(readFileSync(path.join(dir, ".local/share/Trash/info/a b (2).ts.trashinfo"), "utf8"))
    .toBe(`[Trash Info]\nPath=${project}/a%20b.ts\nDeletionDate=2026-12-28T09:05:07\n`);
});
