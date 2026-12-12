// Where the nodes this app runs keep their data: the usual folder in the user's home, or one on a drive they picked
// (docs/nodes.md, On another drive). The choice is in <userData>/node-folders.json, never on the drive itself, so the
// app knows what is missing when the drive isn't connected.
import { constants } from "node:fs";
import { access, chmod, copyFile, lstat, mkdir, readdir, readFile, readlink, realpath, rename, rm, stat, statfs, symlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { reachable } from "./dataFolder.js";

// `folder`: what its folder on a picked drive is called. `data`: a file it has once it ran.
export const nodeKinds = {
  ai: { folder: "MakeWork AI Node", data: "ai-node.json", usual: () => process.env.MAKEWORK_AI_DATA || path.join(homedir(), ".makework-ai") },
  node: { folder: "MakeWork Node", data: "key.json", usual: () => process.env.MAKEWORK_NODE_DATA || path.join(homedir(), ".makework-node") },
};
// Put in a picked folder, so an empty mount point isn't taken for it.
const markerName = ".makework-node-folder";

const there = (file) => stat(file).then(() => true, () => false);

// /proc/mounts writes spaces and the like as \040.
const unescaped = (text) => text.replace(/\\([0-7]{3})/g, (_, code) => String.fromCharCode(parseInt(code, 8)));

/** The folders real drives are mounted at, from the text of /proc/mounts. */
export function mountPoints(text) {
  const seen = new Set();
  const found = [];
  for (const line of text.split("\n")) {
    const [device, at, type] = line.split(" ");
    if (!at || seen.has(device)) continue;
    const drive = (device.startsWith("/dev/") && !device.startsWith("/dev/loop")) || /^(nfs4?|cifs|smb3|fuse\.sshfs|zfs)$/.test(type);
    const dir = unescaped(at);
    if (!drive || /^\/(boot|efi|snap|var\/snap|var\/lib\/(docker|flatpak|snapd))(\/|$)/.test(dir)) continue;
    seen.add(device);
    found.push(dir);
  }
  return found;
}

async function mounted() {
  if (process.platform === "linux") return mountPoints(await readFile("/proc/mounts", "utf8").catch(() => ""));
  if (process.platform === "darwin") return (await readdir("/Volumes").catch(() => [])).map((name) => path.join("/Volumes", name));
  return [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"].map((letter) => `${letter}:\\`);
}

/** Drives a node could be kept on, besides the one the home folder is on: those this user may write to. */
export async function listDrives() {
  const home = await stat(homedir());
  const places = await Promise.all((await mounted()).map(async (dir) => {
    if (!await reachable(dir)) return null;
    const info = await stat(dir).catch(() => null);
    const writable = await access(dir, constants.W_OK).then(() => true, () => false);
    if (!info || info.dev === home.dev || !writable) return null;
    const space = await statfs(dir).catch(() => null);
    return { path: dir, name: path.basename(dir) || dir, free: space ? space.bavail * space.bsize : null };
  }));
  return places.filter((p) => p !== null);
}

async function filesIn(dir, inside = "") {
  const found = [];
  for (const entry of await readdir(path.join(dir, inside), { withFileTypes: true })) {
    const name = path.join(inside, entry.name);
    if (entry.isDirectory()) found.push({ name, kind: "folder", size: 0 }, ...await filesIn(dir, name));
    else if (entry.isSymbolicLink()) found.push({ name, kind: "link", size: 0 });
    else if (entry.isFile()) found.push({ name, kind: "file", size: (await lstat(path.join(dir, name))).size });
  }
  return found;
}

/** Copies a folder's contents, checking each file's size. `onProgress(done, total)` in bytes. */
export async function copyFolder(from, to, onProgress = () => {}) {
  const files = await filesIn(from);
  const total = files.reduce((sum, f) => sum + f.size, 0);
  const space = await statfs(to).catch(() => null);
  if (space && space.bavail * space.bsize < total) throw new Error("There isn't enough free space there for what this node keeps.");
  let done = 0;
  onProgress(0, total);
  for (const { name, kind, size } of files) {
    const [source, target] = [path.join(from, name), path.join(to, name)];
    if (kind === "folder") await mkdir(target, { recursive: true });
    else if (kind === "link") {
      await rm(target, { force: true });
      // Drives in a Windows format may have no links: the file itself goes there instead.
      await symlink(await readlink(source), target).catch(async () => copyFile(await realpath(source), target));
    } else {
      const part = `${target}.copying`;
      await copyFile(source, part);
      if ((await stat(part)).size !== size) throw new Error(`${name} wasn't copied whole; nothing was changed.`);
      await rename(part, target);
      await chmod(target, (await stat(source)).mode).catch(() => {});
      done += size;
      onProgress(done, total);
    }
  }
}

/** The folders of both kinds of node, kept in `file`. */
export function createNodeFolders(file) {
  let saved = null;
  const load = async () => (saved ??= await readFile(file, "utf8").then((t) => JSON.parse(t), () => ({})));
  const save = async () => {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(`${file}.tmp`, JSON.stringify(saved, null, 2));
    await rename(`${file}.tmp`, file);
  };

  /** `chosen`: on a picked drive. `marker`: the file that tells whether a picked folder is there. */
  async function get(kind) {
    const chosen = (await load())[kind];
    const dir = typeof chosen === "string" ? chosen : nodeKinds[kind].usual();
    return { dir, chosen: typeof chosen === "string", marker: path.join(dir, markerName) };
  }

  return {
    get,
    here: async (kind) => {
      const { chosen, marker } = await get(kind);
      return !chosen || reachable(marker);
    },
    // Anything else the app keeps about its nodes (whether it runs one).
    note: async (key, value) => {
      await load();
      saved[key] = value;
      await save();
    },
    noted: async (key) => (await load())[key],

    /**
     * Keeps a node's data in `parent` (a drive or folder; null: the usual folder) from now on, moving what is there.
     * Data already at the new place is used as it is, and the old stays. The node must not be running.
     */
    async moveTo(kind, parent, onProgress) {
      const { folder, data, usual } = nodeKinds[kind];
      const now = await get(kind);
      const target = parent === null ? usual() : path.basename(parent) === folder ? parent : path.join(parent, folder);
      if (path.resolve(target) === path.resolve(now.dir)) return { moved: false, found: false };
      const inside = path.relative(now.dir, target);
      if (inside && !inside.startsWith("..") && !path.isAbsolute(inside)) throw new Error("Pick a folder outside the one it uses now.");
      if (now.chosen && !await reachable(now.marker)) throw new Error("Connect the drive it is on now first, so its data can move.");
      const found = await there(path.join(target, data));
      const moving = !found && await there(path.join(now.dir, data));
      await mkdir(target, { recursive: true, mode: 0o700 });
      if (moving) await copyFolder(now.dir, target, onProgress);
      if (parent !== null) await writeFile(path.join(target, markerName), "MakeWork keeps a node's data in this folder.\n");
      await load();
      if (parent === null) delete saved[kind];
      else saved[kind] = target;
      await save();
      // Everything is at the new place and in use from here on.
      if (moving) await rm(now.dir, { recursive: true, force: true });
      return { moved: moving, found };
    },
  };
}
