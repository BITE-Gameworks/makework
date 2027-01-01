// The folder and single files of this computer that a code channel has open in place, on this device only. Unlike a
// run folder (codeTools.js) these are the person's own files, so the page never names a path: the system's picker or a
// dropped file adds one, and after that the page gives path segments inside the open folder, or an open file's number.
// Every write checks first that the file is still what the page read. No Electron imports, so tests can load this.
import { createHash } from "node:crypto";
import { constants, mkdirSync, readFileSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { isInside } from "./files.js";

// The biggest text the editor opens, and picture, sound or video shown beside it, in bytes.
const textLimit = 1024 * 1024;
const mediaLimit = 64 * 1024 * 1024;
// Files a search looks through at most.
const maxFiles = 200_000;
// Entries of a folder that aren't shown, as VS Code's default files.exclude.
const hidden = new Set([".git", ".svn", ".hg", ".DS_Store", "Thumbs.db"]);
const bom = Buffer.from([0xef, 0xbb, 0xbf]);

const versionOf = (bytes) => createHash("sha256").update(bytes).digest("hex");
const missing = (error) => error?.code === "ENOENT" || error?.code === "ENOTDIR";
const inGit = (relative) => relative.split(path.sep).some((part) => part.toLowerCase() === ".git");
const quoted = (file) => `"${path.basename(file)}"`;

// The text of UTF-8 bytes without their byte order mark, null for anything else: written back, it would be damaged.
function decode(bytes) {
  if (bytes.includes(0)) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

// How a file ends its lines and whether it starts with a byte order mark: the editor works without either, and saving
// puts them back. A file with both kinds of line ends gets the one it has more of, as in VS Code.
function formatOf(bytes) {
  let crlf = 0, lf = 0;
  for (let at = bytes.indexOf(10); at >= 0; at = bytes.indexOf(10, at + 1)) if (bytes[at - 1] === 13) crlf++; else lf++;
  return { bom: bytes.subarray(0, 3).equals(bom), crlf: crlf > lf };
}
function encode(text, format) {
  const lines = String(text).replaceAll("\r\n", "\n");
  const bytes = Buffer.from(format.crlf ? lines.replaceAll("\n", "\r\n") : lines, "utf8");
  return format.bom ? Buffer.concat([bom, bytes]) : bytes;
}

// `file`: where what is open is remembered. `draftsDir`: unsaved texts. `trash(path)`: moves something to the system's
// trash. `git(cwd, args)`: git's output. `refuse(path)`: why a folder or file can't be opened here, or null.
// `shown(path)`: a path as people know it.
export function createCodeFolders({ file: stateFile, draftsDir, trash, git, refuse = () => null, shown = async (at) => at }) {
  let state = {};
  try {
    state = JSON.parse(readFileSync(stateFile, "utf8")) ?? {};
  } catch {
    // Nothing was opened yet.
  }
  let saving = Promise.resolve();
  const saveState = () => (saving = saving.catch(() => {}).then(async () => {
    mkdirSync(path.dirname(stateFile), { recursive: true });
    await fs.writeFile(stateFile, JSON.stringify(state));
  }));

  const keyOf = (workspaceId, channelId) => {
    if (!Number.isSafeInteger(Number(channelId))) throw new Error("Not a channel.");
    return `${workspaceId}/${Number(channelId)}`;
  };
  const placeOfKey = (key) => ({ workspaceId: key.slice(0, key.lastIndexOf("/")), channelId: Number(key.slice(key.lastIndexOf("/") + 1)) });
  const openIn = (key) => ({ folder: state[key]?.folder ?? null, files: state[key]?.files ?? [] });
  const change = (key, next) => {
    if (next.folder || next.files.length) state[key] = next;
    else delete state[key];
    return saveState();
  };

  const folderIn = (key) => {
    const { folder } = openIn(key);
    if (!folder) throw new Error("No folder is open here.");
    return folder;
  };
  const checked = (segments) => {
    if (!Array.isArray(segments) || segments.some((part) => typeof part !== "string" || !part || part === "." || part === ".." || /[\\/\0]/.test(part)))
      throw new Error("Not a path in the open folder.");
    return segments;
  };
  // Where `at` is: path segments in the open folder, or an open file's number.
  const pathOf = (key, at) => {
    if (Array.isArray(at)) return path.join(folderIn(key), ...checked(at));
    const found = openIn(key).files.find((each) => each.id === at);
    if (!found) throw new Error("This file isn't open here.");
    return found.path;
  };
  const realRoot = async (key) => {
    const folder = folderIn(key);
    return fs.realpath(folder).catch(() => { throw new Error(`${folder} isn't there any more: it was moved or deleted, or its drive isn't connected.`); });
  };
  // An entry's own place, links on the way to it followed (not a link at its end). Refused outside the folder, where a
  // link can lead, and inside .git, whose files run programs.
  const entryPath = async (key, segments) => {
    if (!checked(segments).length) throw new Error("Not a path in the open folder.");
    const root = await realRoot(key);
    const file = path.join(root, ...segments);
    const parent = await fs.realpath(path.dirname(file)).catch((e) => { throw missing(e) ? new Error(`The folder of ${quoted(file)} isn't there any more.`) : e; });
    return allowed(root, path.join(parent, path.basename(file)));
  };
  const allowed = (root, file) => {
    if (!isInside(root, file)) throw new Error(`${quoted(file)} is outside the open folder, so it can't be changed from here.`);
    if (inGit(path.relative(root, file))) throw new Error("Git's own files can't be changed from here.");
    return file;
  };
  // Where a file's content is, links followed, and whether it may be written there.
  const contentPath = async (key, at) => {
    const file = pathOf(key, at);
    const real = await fs.realpath(file).catch((e) => { if (missing(e)) return null; throw e; });
    if (!Array.isArray(at)) return { file: real ?? file, writable: true };
    const root = await realRoot(key);
    if (inGit(at.join(path.sep))) throw new Error("Git's own files can't be opened from here.");
    if (!real) return { file: await entryPath(key, at), writable: true };
    return { file: real, writable: isInside(root, real) && !inGit(path.relative(root, real)) };
  };

  // --- Unsaved texts, one file each, named by channel and path ---
  const draftFile = (key, file) => path.join(draftsDir, `${createHash("sha256").update(`${key}|${file}`).digest("hex")}.json`);
  const draftsIn = async (key) => {
    const names = (await fs.readdir(draftsDir).catch(() => [])).filter((name) => name.endsWith(".json"));
    const all = await Promise.all(names.map((name) => fs.readFile(path.join(draftsDir, name), "utf8").then(JSON.parse).catch(() => null)));
    return all.filter((draft) => draft?.key === key && typeof draft.path === "string" && typeof draft.text === "string");
  };
  const writeDraft = async (key, file, text, version) => {
    await fs.mkdir(draftsDir, { recursive: true, mode: 0o700 });
    await fs.writeFile(draftFile(key, file), JSON.stringify({ key, path: file, text, version }), { mode: 0o600 });
  };
  const dropDraft = (key, file) => fs.rm(draftFile(key, file), { force: true });
  const isOrIn = (folder, file) => file === folder || isInside(folder, file);
  const dropDraftsIn = async (key, folder) => {
    for (const draft of await draftsIn(key)) if (isOrIn(folder, draft.path)) await dropDraft(key, draft.path);
  };
  const atOf = (key, file) => {
    const { folder, files } = openIn(key);
    const alone = files.find((each) => each.path === file);
    if (alone) return alone.id;
    return folder && isInside(folder, file) ? path.relative(folder, file).split(path.sep) : null;
  };

  // --- Files of the folder, for searches ---
  async function walk(root, relative, found) {
    for (const entry of await fs.readdir(path.join(root, relative), { withFileTypes: true }).catch(() => [])) {
      if (found.length >= maxFiles) return;
      if (hidden.has(entry.name) || entry.name === "node_modules") continue;
      const child = path.join(relative, entry.name);
      if (entry.isDirectory()) await walk(root, child, found);
      else if (entry.isFile()) found.push(child);
    }
  }
  // What git tracks or would add, so what .gitignore names is left out. A submodule and a repository inside this one are
  // named as one entry, and list their own files.
  async function gitFiles(root, relative, found) {
    const output = await git(path.join(root, relative), ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]);
    for (const name of new Set(output.split("\0").filter(Boolean))) {
      if (found.length >= maxFiles) return;
      const child = path.join(relative, name);
      const stats = await fs.lstat(path.join(root, child)).catch(() => null);
      if (stats?.isFile()) found.push(child);
      else if (stats?.isDirectory()) await gitFiles(root, child, found).catch(() => {});
    }
  }

  // Writes to one file wait for each other.
  const writes = new Map();
  const inTurn = (file, work) => {
    const task = (writes.get(file) ?? Promise.resolve()).catch(() => {}).then(work);
    writes.set(file, task);
    void task.catch(() => {}).finally(() => writes.get(file) === task && writes.delete(file));
    return task;
  };

  return {
    // The open folder, or null; what codeTools.js works in instead of the channel's run folder.
    folder: (workspaceId, channelId) => openIn(keyOf(workspaceId, channelId)).folder,
    // For the code editor's own windows (codeEditors.js): every open folder, the channels one is open in, and the files a
    // channel has open alone.
    openFolders: () => [...new Set(Object.values(state).map((each) => each.folder).filter(Boolean))],
    channelsWith: (folder) => Object.keys(state).filter((key) => state[key].folder === folder).map(placeOfKey),
    openFiles: (place) => (place ? openIn(keyOf(place.workspaceId, place.channelId)).files : []),
    // Unsaved texts of the folder two channels both have open, handed from one to the other. A text the other has
    // unsaved itself stays.
    async moveDrafts(from, to) {
      const [before, after] = [keyOf(from.workspaceId, from.channelId), keyOf(to.workspaceId, to.channelId)];
      const folder = folderIn(after);
      if (before === after) return;
      await Promise.allSettled(writes.values());
      const theirs = new Set((await draftsIn(after)).map((draft) => draft.path));
      for (const draft of await draftsIn(before)) {
        if (!isInside(folder, draft.path) || theirs.has(draft.path)) continue;
        await writeDraft(after, draft.path, draft.text, draft.version);
        await dropDraft(before, draft.path);
      }
    },

    async opened(workspaceId, channelId) {
      const { folder, files } = openIn(keyOf(workspaceId, channelId));
      const described = async (at) => ({ path: at, name: path.basename(at) || at, shown: await shown(at), gone: !(await fs.stat(at).catch(() => null)) });
      return { folder: folder ? await described(folder) : null, files: await Promise.all(files.map(async ({ id, path: at }) => ({ id, ...(await described(at)) }))) };
    },
    async openFolder(workspaceId, channelId, picked) {
      const key = keyOf(workspaceId, channelId);
      const why = refuse(picked);
      if (why) throw new Error(why);
      // The real path: the home folder can be reached through a link (/home is /var/home on some systems), and language
      // servers name files by the real one.
      const folder = await fs.realpath(picked);
      if (!(await fs.stat(folder)).isDirectory()) throw new Error("That isn't a folder.");
      const before = openIn(key);
      if (before.folder && before.folder !== folder) for (const draft of await draftsIn(key))
        if (isInside(before.folder, draft.path) && !isInside(folder, draft.path)) await dropDraft(key, draft.path);
      await change(key, { folder, files: before.files.filter((each) => !isInside(folder, each.path)) });
    },
    async closeFolder(workspaceId, channelId) {
      const key = keyOf(workspaceId, channelId);
      const { folder, files } = openIn(key);
      if (!folder) return;
      await dropDraftsIn(key, folder);
      await change(key, { folder: null, files });
    },
    // Opens a file on its own, unless the open folder holds it. Resolves with where it is.
    async openFile(workspaceId, channelId, picked) {
      const key = keyOf(workspaceId, channelId);
      const why = refuse(picked);
      if (why) throw new Error(why);
      const file = path.join(await fs.realpath(path.dirname(picked)), path.basename(picked));
      if (!(await fs.stat(file)).isFile()) throw new Error("That isn't a file.");
      const { folder, files } = openIn(key);
      const known = atOf(key, file);
      if (known !== null && !(Array.isArray(known) && inGit(known.join(path.sep)))) return known;
      const id = files.reduce((highest, each) => Math.max(highest, each.id), 0) + 1;
      await change(key, { folder, files: [...files, { id, path: file }] });
      return id;
    },
    async closeFile(workspaceId, channelId, id) {
      const key = keyOf(workspaceId, channelId);
      const { folder, files } = openIn(key);
      const found = files.find((each) => each.id === id);
      if (!found) return;
      await dropDraft(key, found.path);
      await change(key, { folder, files: files.filter((each) => each !== found) });
    },

    // The entries of folders, in the order asked; null for one that isn't there.
    async list(workspaceId, channelId, folders) {
      const key = keyOf(workspaceId, channelId);
      return Promise.all(folders.map(async (segments) => {
        const dir = pathOf(key, segments);
        const entries = inGit(segments.join(path.sep)) ? null : await fs.readdir(dir, { withFileTypes: true }).catch(() => null);
        return entries && Promise.all(entries.filter((entry) => !hidden.has(entry.name)).map(async (entry) => ({
          name: entry.name,
          dir: entry.isDirectory() || (entry.isSymbolicLink() && !!(await fs.stat(path.join(dir, entry.name)).catch(() => null))?.isDirectory()),
        })));
      }));
    },
    // Every file a search looks at, in path segments.
    async files(workspaceId, channelId) {
      const root = folderIn(keyOf(workspaceId, channelId));
      const found = [];
      try {
        await gitFiles(root, "", found);
      } catch {
        // Not a repository, or no git.
        found.length = 0;
        await walk(root, "", found);
      }
      return found.map((relative) => relative.split(path.sep));
    },
    // A text file as the editor gets it, lines ended by \n alone. `version` is what saving is checked against.
    // `readOnly`: why it can't be saved. null for a file that isn't text or is too big.
    async readText(workspaceId, channelId, at) {
      const { file, writable } = await contentPath(keyOf(workspaceId, channelId), at);
      const stats = await fs.stat(file).catch((e) => { throw missing(e) ? new Error(`${quoted(file)} isn't there any more.`) : e; });
      if (!stats.isFile() || stats.size > textLimit) return null;
      const bytes = await fs.readFile(file);
      if (bytes.includes(0)) return null;
      const text = decode(bytes);
      const readOnly = text === null ? "This file isn't UTF-8 text, so saving it here would damage it."
        : writable ? null : "This file is outside the open folder.";
      return { text: (text ?? bytes.toString("latin1")).replaceAll("\r\n", "\n"), version: versionOf(bytes), readOnly };
    },
    async readBytes(workspaceId, channelId, at) {
      const { file } = await contentPath(keyOf(workspaceId, channelId), at);
      const stats = await fs.stat(file);
      return stats.isFile() && stats.size <= mediaLimit ? new Uint8Array(await fs.readFile(file)) : null;
    },
    // Saves a text over the version it was made from. Resolves with the new version, or with why nothing was written:
    // "changed" or "gone" on disk since. `force` writes it anyway.
    async writeText(workspaceId, channelId, at, text, { version = null, force = false } = {}) {
      const key = keyOf(workspaceId, channelId);
      const { file, writable } = await contentPath(key, at);
      if (!writable) throw new Error(`${quoted(file)} is outside the open folder, so it can't be changed from here.`);
      return inTurn(file, async () => {
        const now = await fs.readFile(file).catch((e) => { if (missing(e)) return null; throw e; });
        if (!force && (now === null || versionOf(now) !== version)) return { saved: false, reason: now === null ? "gone" : "changed" };
        if (!force && decode(now) === null) throw new Error("This file isn't UTF-8 text, so saving it here would damage it.");
        const bytes = encode(text, now ? formatOf(now) : { bom: false, crlf: false });
        // Written in place, so the file keeps its permissions, its owner and links to it.
        await fs.writeFile(file, bytes);
        await dropDraft(key, pathOf(key, at));
        return { saved: true, version: versionOf(bytes) };
      });
    },
    async create(workspaceId, channelId, segments, dir) {
      const file = await entryPath(keyOf(workspaceId, channelId), segments);
      try {
        if (dir) await fs.mkdir(file);
        else await fs.writeFile(file, "", { flag: "wx" });
      } catch (e) {
        throw e?.code === "EEXIST" ? new Error(`${quoted(file)} is already there.`) : e;
      }
    },
    async move(workspaceId, channelId, from, to) {
      const key = keyOf(workspaceId, channelId);
      const [source, target] = [await entryPath(key, from), await entryPath(key, to)];
      const there = await fs.lstat(target).catch(() => null);
      const own = await fs.lstat(source).catch((e) => { throw missing(e) ? new Error(`${quoted(source)} isn't there any more.`) : e; });
      // On systems that ignore case, a name that only changes its case is found as itself.
      if (there && !(there.ino === own.ino && there.dev === own.dev && source.toLowerCase() === target.toLowerCase())) throw new Error(`${quoted(target)} is already there.`);
      if (isInside(source, target)) throw new Error("A folder can't be moved into itself.");
      await fs.rename(source, target);
      const [before, after] = [pathOf(key, from), pathOf(key, to)];
      for (const draft of await draftsIn(key)) {
        if (!isOrIn(before, draft.path)) continue;
        await writeDraft(key, path.join(after, path.relative(before, draft.path)), draft.text, draft.version);
        await dropDraft(key, draft.path);
      }
    },
    // A file or folder as it is on disk, links as links.
    async copy(workspaceId, channelId, from, to) {
      const key = keyOf(workspaceId, channelId);
      const [source, target] = [await entryPath(key, from), await entryPath(key, to)];
      const own = await fs.lstat(source).catch((e) => { throw missing(e) ? new Error(`${quoted(source)} isn't there any more.`) : e; });
      if (own.isDirectory() && isOrIn(source, target)) throw new Error("A folder can't be copied into itself.");
      const taken = (e) => { throw e?.code === "EEXIST" ? new Error(`${quoted(target)} is already there.`) : e; };
      if (!own.isDirectory()) {
        await (own.isSymbolicLink() ? fs.readlink(source).then((link) => fs.symlink(link, target)) : fs.copyFile(source, target, constants.COPYFILE_EXCL)).catch(taken);
        return;
      }
      await fs.mkdir(target, { mode: own.mode | 0o700 }).catch(taken);
      try {
        await fs.cp(source, target, { recursive: true, force: false, verbatimSymlinks: true });
      } catch (e) {
        // Half a folder would look like a whole one.
        await fs.rm(target, { recursive: true, force: true });
        throw e;
      }
    },
    async trash(workspaceId, channelId, segments) {
      const key = keyOf(workspaceId, channelId);
      const file = await entryPath(key, segments);
      await trash(file);
      await dropDraftsIn(key, pathOf(key, segments));
    },

    async drafts(workspaceId, channelId) {
      const key = keyOf(workspaceId, channelId);
      // Another window may have written its last ones only now, as the channel left it.
      await Promise.allSettled(writes.values());
      return (await draftsIn(key)).map(({ path: file, text, version }) => ({ at: atOf(key, file), text, version })).filter((draft) => draft.at !== null);
    },
    saveDraft(workspaceId, channelId, at, text, version) {
      const key = keyOf(workspaceId, channelId);
      const file = pathOf(key, at);
      return inTurn(draftFile(key, file), () => writeDraft(key, file, String(text), version ?? null));
    },
    dropDraft(workspaceId, channelId, at) {
      const key = keyOf(workspaceId, channelId);
      const file = pathOf(key, at);
      return inTurn(draftFile(key, file), () => dropDraft(key, file));
    },
  };
}
