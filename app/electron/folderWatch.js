// Watches a run folder, or a folder opened in place, for files that change, come or go, for the code view's TypeScript and its language servers
// (workspace/didChangeWatchedFiles). As with VS Code's default files.watcherExclude, nothing inside .git or inside an
// installed package (node_modules/<package>/...) is watched; packages coming and going are.
import { watch } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";

// Folders watched one by one (Linux has no recursive watch); past this, new folders go unwatched.
const maxFolders = 4000;
// Changes are sent together once the folder is quiet this long, in milliseconds.
const settleTime = 150;

// Whether changes directly inside a folder are watched, by the folder's path in the run folder.
export function watchedFolder(segments) {
  if (segments.includes(".git")) return false;
  const at = segments.indexOf("node_modules");
  if (at < 0) return true;
  const rest = segments.slice(at + 1);
  return rest.length === 0 || (rest.length === 1 && rest[0].startsWith("@"));
}

// `onChange([{ path, type }])`: paths are segments inside the root, `type` is created, changed or deleted.
export function watchFolder(root, onChange) {
  const recursive = process.platform === "darwin" || process.platform === "win32";
  const watchers = new Map();
  let pending = new Map();
  let timer = null;
  let closed = false;

  const segmentsOf = (relative) => (relative ? relative.split(path.sep) : []);
  const note = (relative, renamed) => {
    if (closed || !relative || relative.startsWith("..") || path.isAbsolute(relative)) return;
    pending.set(relative, pending.get(relative) || renamed);
    clearTimeout(timer);
    timer = setTimeout(() => void flush(), settleTime);
  };
  const listen = (relative) => {
    if (watchers.has(relative) || watchers.size >= maxFolders || !watchedFolder(segmentsOf(relative))) return;
    try {
      const watcher = watch(path.join(root, relative), { persistent: false }, (event, name) => {
        if (name) note(path.join(relative, String(name)), event === "rename");
      });
      watcher.on("error", () => forget(relative));
      watchers.set(relative, watcher);
    } catch {
      // Gone already, or not readable.
    }
  };
  const forget = (relative) => {
    for (const [at, watcher] of watchers) {
      if (at === relative || at.startsWith(`${relative}${path.sep}`)) {
        watcher.close();
        watchers.delete(at);
      }
    }
  };
  // Watches a folder and the folders below it; `found` gets the files already in a folder that just came.
  const walk = async (relative, found) => {
    if (closed || watchers.size >= maxFolders || !watchedFolder(segmentsOf(relative))) return;
    listen(relative);
    const entries = await fs.readdir(path.join(root, relative), { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const child = path.join(relative, entry.name);
      if (entry.isDirectory()) await walk(child, found);
      else found?.push(child);
    }
  };
  const flush = async () => {
    timer = null;
    const batch = pending;
    pending = new Map();
    const changes = [];
    for (const [relative, renamed] of batch) {
      const stats = await fs.stat(path.join(root, relative)).catch(() => null);
      if (!stats) {
        forget(relative);
        changes.push({ path: segmentsOf(relative), type: "deleted" });
        continue;
      }
      changes.push({ path: segmentsOf(relative), type: renamed ? "created" : "changed" });
      if (renamed && stats.isDirectory() && !recursive) {
        const found = [];
        await walk(relative, found);
        for (const file of found) changes.push({ path: segmentsOf(file), type: "created" });
      }
    }
    if (!closed && changes.length) onChange(changes);
  };

  if (recursive) {
    try {
      const watcher = watch(root, { persistent: false, recursive: true }, (event, name) => {
        if (!name) return;
        const relative = String(name);
        if (watchedFolder(segmentsOf(path.dirname(relative) === "." ? "" : path.dirname(relative)))) note(relative, event === "rename");
      });
      watcher.on("error", () => {});
      watchers.set("", watcher);
    } catch {
      // The folder isn't there yet; the next sync makes it and the view watches again.
    }
  } else void walk("");

  return {
    close() {
      closed = true;
      clearTimeout(timer);
      for (const watcher of watchers.values()) watcher.close();
      watchers.clear();
    },
  };
}
