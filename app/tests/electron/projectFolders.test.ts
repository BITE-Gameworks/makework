// Which project in ~/MakeWork/Repositories an imported folder is, and a project's folder by its name.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProjectFolders } from "../../electron/projectFolders.js";

// Links to folders need a right on Windows that test machines may lack; a junction needs none.
const link = (target: string, at: string) => symlinkSync(target, at, "junction");

describe("projects in the clone folder", () => {
  let dir: string;
  let root: string;
  const projects = () => createProjectFolders(() => root);

  beforeEach(() => {
    dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), "mw-projects-")));
    root = path.join(dir, "home", "Repositories");
    mkdirSync(path.join(root, "game", "src", "ui"), { recursive: true });
    writeFileSync(path.join(root, "game", "src", "ui", "menu.ts"), "");
    writeFileSync(path.join(root, "loose.txt"), "");
    mkdirSync(path.join(dir, "elsewhere", "game"), { recursive: true });
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("knows a project by its folder, and by a folder inside it", async () => {
    expect(await projects().nameOf(path.join(root, "game"))).toBe("game");
    expect(await projects().nameOf(path.join(root, "game", "src"))).toBe("game");
  });

  it("knows none for the clone folder itself, a file in it, or a folder elsewhere", async () => {
    for (const other of [root, path.join(root, "loose.txt"), dir, path.join(dir, "elsewhere", "game"), path.join(root, "missing"), "game", "", null])
      expect(await projects().nameOf(other)).toBeNull();
  });

  it("finds a project through either path of a linked home folder", async () => {
    link(path.join(dir, "home"), path.join(dir, "linked"));
    expect(await projects().nameOf(path.join(dir, "linked", "Repositories", "game"))).toBe("game");
    const linked = createProjectFolders(() => path.join(dir, "linked", "Repositories"));
    expect(await linked.nameOf(path.join(root, "game"))).toBe("game");
    expect(await linked.folderOf("game")).toBe(path.join(dir, "linked", "Repositories", "game"));
  });

  it("takes the imported folder from a file inside it", async () => {
    const file = path.join(root, "game", "src", "ui", "menu.ts");
    expect(await projects().ofImported(file, 3)).toBe("game");
    expect(await projects().ofImported(file, 1)).toBe("game");
    // The clone folder as a whole was imported: no single project.
    expect(await projects().ofImported(file, 4)).toBeNull();
    for (const [path, levels] of [["", 1], [file, 0], [file, 1.5], [file, "3"], [undefined, 1]])
      expect(await projects().ofImported(path, levels)).toBeNull();
  });

  it("gives a folder only for a plain folder directly in the clone folder", async () => {
    link(path.join(dir, "elsewhere"), path.join(root, "link"));
    expect(await projects().folderOf("game")).toBe(path.join(root, "game"));
    for (const name of ["missing", "loose.txt", "link", ".", "..", "game/src", "..\\..", "", null, undefined, 5])
      expect(await projects().folderOf(name)).toBeNull();
  });
});
