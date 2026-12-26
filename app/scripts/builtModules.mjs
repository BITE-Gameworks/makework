// Compares two builds of a part (scripts/release-parts.mjs) source file by source file.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

// A module's name in any checkout: packages by their place in node_modules, the rest by repository path. An old checkout
// borrows the packages of this one, and with them app/vendor/, which npm links there.
export function moduleName(root, id) {
  const path = id.replace(/^\0/, "").split("?")[0].replaceAll("\\", "/");
  const at = [path.indexOf("node_modules/"), path.indexOf("app/vendor/")].find((i) => i >= 0) ?? -1;
  return at >= 0 ? path.slice(at) : path.startsWith("/") || /^[A-Za-z]:/.test(path) ? relative(root, path).replaceAll("\\", "/") : path;
}

// The bundler numbers names that exist twice (`send$2`), so a new name elsewhere renumbers them in unchanged files.
// It also starts a module with a comment that has its path.
const comparable = (code) => code.replace(/^\/\/(#region |#endregion| \S.*\.([cm]?[jt]sx?|json)$).*\n?/gm, "").replace(/(?<=[\w$])\$\d+\b/g, "");

function linesBetween(before, now) {
  const dir = mkdtempSync(join(tmpdir(), "makework-modules-"));
  try {
    writeFileSync(join(dir, "before"), before);
    writeFileSync(join(dir, "now"), now);
    const { stdout } = spawnSync("git", ["diff", "--no-index", "--no-color", "before", "now"], { cwd: dir, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    return stdout.split("\n").slice(4).join("\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// The modules (name -> built code) that differ, with their lines added and removed.
export function changedModules(before, now) {
  return [...new Set([...Object.keys(before), ...Object.keys(now)])].sort().flatMap((name) => {
    const [a, b] = [before[name] ?? "", now[name] ?? ""].map(comparable);
    if (a === b) return [];
    const diff = linesBetween(a, b);
    const count = (sign) => diff.split("\n").filter((line) => line.startsWith(sign)).length;
    return [{ name, diff, added: count("+"), removed: count("-") }];
  });
}

// Whether a changed module is the part's own work: a folder in `own`, or a package bundled into it. The rest is code it
// shares with the app, which it may include without using.
export const isOwn = (name, own) => name.startsWith("node_modules/") || own.some((folder) => name.startsWith(folder));
