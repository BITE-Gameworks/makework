// The code editor's own windows, one per folder: what other programs open (codeArgs.js), and the channel each window
// shows its folder in. The page picks the channel and never names a path: a window's folder and the files waiting for it
// are kept here. No Electron imports, so tests can run this.
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { isInside } from "./files.js";

// What the top folder of a project has.
const projectNames = new Set([".git", "project.godot", "ProjectSettings"]);
const projectEndings = [".sln", ".slnx", ".uproject"];
const marksProject = (name) => projectNames.has(name) || projectEndings.some((ending) => name.endsWith(ending));

// The project a file is in: the nearest folder above it that looks like one, below the home folder; null without one.
export async function projectOf(file, home) {
  for (let dir = path.dirname(file); dir !== home && dir !== path.dirname(dir); dir = path.dirname(dir))
    if ((await fs.readdir(dir).catch(() => [])).some(marksProject)) return dir;
  return null;
}

// The real path of something that is there, a link at its end kept (as codeFolders.js keeps files), and what it is.
async function look({ path: wanted, line, column }) {
  const stats = await fs.stat(wanted).catch(() => null);
  if (!stats) return { path: wanted, kind: "missing" };
  if (stats.isDirectory()) return { path: await fs.realpath(wanted), kind: "folder" };
  return { path: path.join(await fs.realpath(path.dirname(wanted)), path.basename(wanted)), kind: "file", line, column };
}

// `folders`: codeFolders.js. `openWindow(editor)` makes a window and returns { id, show(), tell(), close() }: `id` is its
// page's, `tell` says that files wait for it. `refuse(path)`: why something can't be opened, or null. `shown(path)`: a
// path as people know it. `letGo(place, id)`: takes a channel out of the other windows that show it, for the editor `id`;
// resolves once their unsaved texts are on their way.
export function createCodeEditors({ folders, openWindow, home, refuse = () => null, shown = async (at) => at, letGo = async () => {} }) {
  // The home folder can be reached through a link, and files are kept by their real paths.
  const realHome = fs.realpath(home).catch(() => home);
  const editors = new Map();
  const editorOf = (id) => {
    const editor = editors.get(id);
    if (!editor) throw new Error("This window isn't a code editor.");
    return editor;
  };
  const withFolder = (folder) => [...editors.values()].find((editor) => editor.folder === folder);
  // The innermost of `list` that holds a file.
  const holding = (list, file) => list.filter((folder) => folder && isInside(folder, file)).sort((a, b) => b.length - a.length)[0];
  const folderFor = async (file) => holding([...editors.values()].map((editor) => editor.folder), file)
    ?? holding(folders.openFolders(), file) ?? projectOf(file, await realHome);

  function openIn(folder, files, problems) {
    const known = withFolder(folder);
    if (known) {
      known.files.push(...files);
      known.problems.push(...problems);
      known.window.tell();
      return known.window.show();
    }
    const editor = { folder, files, problems, place: null, window: null };
    editor.window = openWindow(editor);
    editors.set(editor.window.id, editor);
  }

  async function openNow({ paths }) {
    const found = await Promise.all(paths.map(async (wanted) => {
      const why = refuse(wanted.path);
      return why ? { kind: "refused", why } : look(wanted);
    }));
    const problems = found.flatMap((each) => (each.kind === "refused" ? [each.why] : each.kind === "missing" ? [`${path.basename(each.path)} isn't there.`] : []));
    const opened = found.filter((each) => each.kind === "folder").map((each) => each.path);
    // Files go to the folder they came with, else to the project each is in.
    const windows = new Map(opened.map((folder) => [folder, []]));
    for (const file of found.filter((each) => each.kind === "file")) {
      const folder = opened[0] ?? await folderFor(file.path);
      windows.set(folder, [...(windows.get(folder) ?? []), file]);
    }
    if (!windows.size) windows.set(null, []);
    for (const [folder, files] of windows) openIn(folder, files, problems.splice(0));
  }

  // One at a time, so two files opened at once find the same window.
  let opening = Promise.resolve();
  // One at a time: a page that let go doesn't say of what.
  let lettingGo = Promise.resolve();
  const letGoFor = (place, id) => (lettingGo = lettingGo.then(() => letGo(place, id)).catch(() => {}));
  return {
    open(request) {
      const result = opening.then(() => openNow(request));
      opening = result.catch(() => {});
      return result;
    },
    has: (id) => editors.has(id),
    // The channels the windows show, which other windows leave to them.
    places: () => [...editors.values()].map((editor) => editor.place).filter(Boolean),
    closed: (id) => void editors.delete(id),
    // A folder picked in an editor window gets a window of its own; an editor without a folder makes way for it.
    async pickedFolder(id, folder) {
      const editor = editorOf(id);
      await this.open({ paths: [{ path: folder }] });
      if (editor.folder === null && !folders.openFiles(editor.place).length) editor.window.close();
    },

    // Closing its folder leaves an editor window with files alone; the folder then opens in another one.
    closedFolder(id) {
      const editor = editors.get(id);
      if (editor) editor.folder = null;
    },

    // What the window is for, and the channels its folder is already open in on this computer.
    async state(id) {
      const { folder } = editorOf(id);
      return {
        project: folder && { key: createHash("sha256").update(folder).digest("hex").slice(0, 16), name: path.basename(folder), shown: await shown(folder) },
        openIn: folder ? folders.channelsWith(folder) : [],
      };
    },
    // Shows the window's folder in a channel, which leaves the windows that showed it. Unsaved texts come along from
    // there, and from the channel this window was in before.
    async connect(id, workspaceId, channelId) {
      const editor = editorOf(id);
      const place = { workspaceId: String(workspaceId), channelId: Number(channelId) };
      if (editor.folder) {
        const other = folders.folder(place.workspaceId, place.channelId);
        if (other && other !== editor.folder) throw new Error(`That channel has another folder open on this computer: ${path.basename(other)}.`);
      }
      await letGoFor(place, id);
      if (editor.folder) {
        await folders.openFolder(place.workspaceId, place.channelId, editor.folder);
        if (editor.place) await folders.moveDrafts(editor.place, place);
      }
      editor.place = place;
    },
    // Opens the files waiting for this window, in the channel it shows, and says where they are. Other windows and
    // channels have none.
    async take(id, workspaceId, channelId) {
      const editor = editors.get(id);
      if (editor?.place?.workspaceId !== workspaceId || editor.place.channelId !== channelId) return { files: [], problems: [] };
      const problems = editor.problems.splice(0);
      const files = [];
      for (const { path: file, line, column } of editor.files.splice(0)) {
        try {
          files.push({ at: await folders.openFile(workspaceId, channelId, file), line, column });
        } catch (e) {
          problems.push(e.message);
        }
      }
      return { files, problems };
    },
  };
}
