// Moves a file or folder to the trash in the home folder, as the freedesktop.org trash specification describes it: for
// Linux systems where Electron finds no trash program, as in the Flatpak. No Electron imports, so tests can load this.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { numbered } from "./files.js";

const twoDigits = (n) => String(n).padStart(2, "0");
const localTime = (at) => `${at.getFullYear()}-${twoDigits(at.getMonth() + 1)}-${twoDigits(at.getDate())}T${twoDigits(at.getHours())}:${twoDigits(at.getMinutes())}:${twoDigits(at.getSeconds())}`;

export async function homeTrash(file, home = os.homedir(), now = new Date()) {
  const trash = path.join(home, ".local", "share", "Trash");
  for (const name of ["files", "info"]) await fs.mkdir(path.join(trash, name), { recursive: true, mode: 0o700 });
  const about = `[Trash Info]\nPath=${file.split("/").map(encodeURIComponent).join("/")}\nDeletionDate=${localTime(now)}\n`;
  for (let n = 1; ; n++) {
    const name = n === 1 ? path.basename(file) : numbered(path.basename(file), n);
    const info = path.join(trash, "info", `${name}.trashinfo`);
    // Making the info file first claims the name.
    try {
      await fs.writeFile(info, about, { flag: "wx" });
    } catch (e) {
      if (e?.code === "EEXIST") continue;
      throw e;
    }
    const target = path.join(trash, "files", name);
    try {
      if (await fs.lstat(target).catch(() => null)) {
        await fs.rm(info, { force: true });
        continue;
      }
      await fs.rename(file, target);
      return target;
    } catch (e) {
      await fs.rm(info, { force: true });
      throw e?.code === "EXDEV" ? new Error("It is on another drive than the trash. Delete it in your file manager.") : e;
    }
  }
}
