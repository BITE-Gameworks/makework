// Projects in the folder repositories are cloned into (~/MakeWork/Repositories): which one an imported folder is, and
// a project's folder by its name, which is all the page ever gives. No Electron imports, so tests can load this.
import fs from "node:fs/promises";
import path from "node:path";
import { isInside } from "./files.js";

// `root()`: the folder the projects are in.
export function createProjectFolders(root) {
  // A project is a plain folder directly in `root`; null for anything else.
  async function folderOf(name) {
    if (typeof name !== "string" || !name || name === "." || name === ".." || /[\\/\0]/.test(name)) return null;
    const folder = path.join(root(), name);
    const there = await fs.lstat(folder).catch(() => null);
    return there?.isDirectory() ? folder : null;
  }

  // The project a folder is or lies in. Real paths are compared, since the home folder can be reached through a link
  // (/home is /var/home on some systems) and a picker may give either path.
  async function nameOf(folder) {
    if (typeof folder !== "string" || !path.isAbsolute(folder)) return null;
    const [base, at] = await Promise.all([root(), folder].map((p) => fs.realpath(p).catch(() => null)));
    if (!base || !at || !isInside(base, at)) return null;
    const name = path.relative(base, at).split(path.sep)[0];
    return (await folderOf(name)) ? name : null;
  }

  return {
    folderOf, nameOf,
    // The project of an imported folder, from the path of a file `levels` folders deep in it (1: directly in it).
    ofImported(file, levels) {
      if (typeof file !== "string" || !path.isAbsolute(file) || !Number.isSafeInteger(levels) || levels < 1) return Promise.resolve(null);
      return nameOf(path.resolve(file, ...Array.from({ length: levels }, () => "..")));
    },
  };
}
