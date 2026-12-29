// A code view's files when a folder or files of this computer are open in place: read from disk, edited here, and
// written back when the person saves. Nothing goes to the workspace. Unsaved texts are kept by the desktop app, so
// closing the view or the app loses none (electron/codeFolders.js).
import { onCleanup } from "solid-js";
import { createStore } from "solid-js/store";
import * as Y from "yjs";
import type { CodeDisk, DiskPlace, OpenedPlace } from "../../../core/desktopTypes";
import { liveTextRemote } from "../../../core/liveText";
import { readJson, writeJson } from "../../../core/storage";
import { freeCopyName, textChange, type CodeFile } from "./data";
import { applyChanges, changedMeanwhile, exchangeIn } from "./fixFiles";
import { changesOf } from "./fixes";
import { createFolderTree } from "./folderTree";
import type { CodeText, DiskSource, SaveResult } from "./source";

// An unsaved text is kept this long after typing stops, in milliseconds.
const keepDelay = 500;

export interface Opened { folder: OpenedPlace | null; files: (OpenedPlace & { id: number })[] }

// A file whose text is open or unsaved. `saved`: what is on disk, null when that isn't what the text was made from.
interface Buffer {
  doc: Y.Doc;
  ytext: Y.Text;
  saved: string | null;
  version: string | null;
  readOnly: string | null;
  // The editor shows it: it stays although nothing is unsaved.
  shown: boolean;
  timer?: ReturnType<typeof setTimeout>;
}

interface Remembered { root: string | null; open: DiskPlace[]; expanded: string[][] }

export function createFolderSource(options: {
  disk: CodeDisk; workspaceId: string; channelId: number; place: string; opened: () => Opened; onError: (error: unknown) => void;
}): DiskSource {
  const { disk, workspaceId, channelId, onError } = options;
  const root = options.opened().folder?.path ?? null;
  const [dirty, setDirty] = createStore<Record<number, boolean>>({});
  const buffers = new Map<number, Buffer>();
  const tree = createFolderTree({ list: (folders) => disk.list(workspaceId, channelId, folders), hasRoot: root !== null, keep: (id) => !!dirty[id] });
  const idAt = (at: DiskPlace) => (Array.isArray(at) ? tree.idAt(at) : tree.idOfAlone(at));
  const placeOf = (id: number) => tree.placeOf(id);
  tree.setAlone(options.opened().files);

  // --- Texts ---
  // While another folder may take this one's place, a path could already mean another file.
  let paused = false;
  const keepDraft = (id: number) => {
    const buffer = buffers.get(id);
    if (!buffer || paused) return;
    clearTimeout(buffer.timer);
    buffer.timer = undefined;
    const done = dirty[id] ? disk.saveDraft(workspaceId, channelId, placeOf(id), buffer.ytext.toString(), buffer.version) : disk.dropDraft(workspaceId, channelId, placeOf(id));
    return done.catch(onError);
  };
  const keepDrafts = () => Promise.all([...buffers].map(([id, buffer]) => (buffer.timer === undefined ? undefined : keepDraft(id))));
  const looked = (id: number, buffer: Buffer) => {
    const unsaved = buffer.saved === null || buffer.ytext.toString() !== buffer.saved;
    if (unsaved === !!dirty[id]) return;
    setDirty(id, unsaved || undefined!);
    if (!unsaved) tree.release(id);
  };
  const letGo = (id: number) => {
    const buffer = buffers.get(id);
    if (!buffer || buffer.shown || dirty[id]) return;
    clearTimeout(buffer.timer);
    buffer.doc.destroy();
    buffers.delete(id);
  };
  const make = (id: number, text: string, from: Pick<Buffer, "saved" | "version" | "readOnly">): Buffer => {
    const doc = new Y.Doc();
    const ytext = doc.getText("body");
    ytext.insert(0, text);
    const buffer: Buffer = { doc, ytext, ...from, shown: false };
    buffers.set(id, buffer);
    looked(id, buffer);
    doc.on("update", (_update: Uint8Array, origin: unknown) => {
      if (origin === liveTextRemote) return;
      looked(id, buffer);
      clearTimeout(buffer.timer);
      buffer.timer = setTimeout(() => void keepDraft(id), keepDelay);
    });
    return buffer;
  };
  // Takes the text on disk into an open one, as an edit from elsewhere: the caret stays where it was.
  const take = (id: number, buffer: Buffer, read: { text: string; version: string; readOnly: string | null }) => {
    const before = buffer.ytext.toString();
    Object.assign(buffer, { saved: read.text, version: read.version, readOnly: read.readOnly });
    if (before !== read.text) {
      const { start, remove, insert } = textChange(before, read.text);
      buffer.doc.transact(() => {
        if (remove) buffer.ytext.delete(start, remove);
        if (insert) buffer.ytext.insert(start, insert);
      }, liveTextRemote);
    }
    const kept = dirty[id];
    looked(id, buffer);
    if (kept) void keepDraft(id);
  };
  // null when it isn't there; undefined when it can't be edited any more (now binary or too big).
  const readNow = async (id: number) => {
    try {
      return (await disk.readText(workspaceId, channelId, placeOf(id))) ?? undefined;
    } catch {
      return null;
    }
  };
  const lookAgain = async (id: number) => {
    const buffer = buffers.get(id);
    const before = buffer?.version;
    const read = await readNow(id);
    // Saved or read again meanwhile: what was read here may be older than that.
    if (!read || !buffer || buffers.get(id) !== buffer || buffer.version !== before || read.version === before) return;
    // Unsaved edits stay as they are; saving them tells that the file changed.
    if (!dirty[id] || buffer.ytext.toString() === read.text) take(id, buffer, read);
  };
  const bufferOf = async (id: number) => {
    const known = buffers.get(id);
    if (known) return known;
    const read = await disk.readText(workspaceId, channelId, placeOf(id));
    return read && (buffers.get(id) ?? make(id, read.text, { saved: read.text, version: read.version, readOnly: read.readOnly }));
  };

  const ready = (async () => {
    const drafts = await disk.drafts(workspaceId, channelId);
    const unsaved: number[] = [];
    for (const { at, text, version } of drafts) {
      const id = idAt(at);
      const read = await readNow(id);
      const same = read && read.version === version;
      if (read && read.text === text) {
        await disk.dropDraft(workspaceId, channelId, at);
        continue;
      }
      make(id, text, { saved: same ? read.text : null, version, readOnly: null });
      // Kept in the tree although its file may be gone.
      await tree.reveal([id]);
      if (!tree.file(id) && Array.isArray(at)) tree.keepMissing(at);
      unsaved.push(id);
    }
    return unsaved;
  })().catch((error): number[] => {
    onError(error);
    return [];
  }).then((unsaved) => [...options.opened().files.map((file) => tree.idOfAlone(file.id)), ...unsaved]);

  const leaving = () => void keepDrafts();
  window.addEventListener("pagehide", leaving);
  onCleanup(() => {
    window.removeEventListener("pagehide", leaving);
    void keepDrafts();
    buffers.forEach((buffer) => buffer.doc.destroy());
    buffers.clear();
  });

  // --- Entries ---
  const pathOf = (file: CodeFile) => {
    const at = placeOf(file.id);
    if (!Array.isArray(at)) throw new Error("This file was opened alone, so it can't be changed here.");
    return at;
  };
  const inside = (parent: number | null, name: string) => [...(parent === null ? [] : placeOf(parent) as string[]), name];
  const parentId = (path: string[]) => (path.length > 1 ? tree.idAt(path.slice(0, -1)) : null);
  // `make` puts it on disk.
  const add = async (path: string[], make: () => Promise<void>) => {
    const change = async (act: () => Promise<void>) => {
      await here();
      await act();
      await tree.refresh([parentId(path)]);
    };
    const create = () => change(make);
    await create();
    return { id: tree.idAt(path), redo: create, undo: () => change(() => disk.trash(workspaceId, channelId, path)) };
  };
  const create = (path: string[], folder: boolean) => add(path, () => disk.create(workspaceId, channelId, path, folder));
  // Undo steps outlive the view: they do nothing to another folder opened since.
  const here = async () => {
    if ((await disk.opened(workspaceId, channelId)).folder?.path !== root) throw new Error("That folder isn't open here any more.");
  };
  const relocate = async (from: string[], to: string[]) => {
    const move = async (a: string[], b: string[]) => {
      await here();
      // Kept first, so the app moves the newest unsaved texts along.
      await keepDrafts();
      await disk.move(workspaceId, channelId, a, b);
      await tree.moved(a, b);
    };
    await move(from, to);
    return { undo: () => move(to, from), redo: () => move(from, to) };
  };

  const memoryKey = `code.disk.${options.place}`;
  const stored = readJson<Remembered | null>(memoryKey, null);
  const memory: Remembered = stored?.root === root ? stored : { root, open: [], expanded: [] };
  const remember = (change: Partial<Remembered>) => writeJson(memoryKey, Object.assign(memory, change));

  // Files by name are listed again once the folder changed, or after a while: not every folder is watched.
  let listed: { changes: number; at: number; files: Promise<CodeFile[]> } | undefined;
  const listedFor = 10_000;

  return {
    local: true, tree, ready, idAt, pathOf, setAlone: tree.setAlone,
    remembered: { open: memory.open.map(idAt), expanded: memory.expanded.map(idAt) },
    rememberOpen: (ids) => remember({ open: ids.map(placeOf) }),
    rememberExpanded: (ids) => remember({ expanded: ids.map(placeOf).filter((at): at is string[] => Array.isArray(at)) }),
    diskName: (file) => file.name,
    alone: (file) => tree.alone(file.id) ?? null,

    addFile: (parent, name) => create(inside(parent, name), false),
    addFolder: (parent, name) => create(inside(parent, name), true),
    rename: (file, name) => {
      const from = pathOf(file);
      return relocate(from, [...from.slice(0, -1), name]);
    },
    move: (file, parent) => {
      const from = pathOf(file);
      return relocate(from, inside(parent, from.at(-1)!));
    },
    async copy(file, parent) {
      const from = pathOf(file);
      await tree.ensure(parent);
      const to = inside(parent, freeCopyName(file, tree.children(parent).map((each) => each.name)));
      return add(to, () => disk.copy(workspaceId, channelId, from, to));
    },
    async remove(file) {
      const path = pathOf(file);
      await disk.trash(workspaceId, channelId, path);
      // Its unsaved texts go with it.
      for (const id of [...buffers.keys()]) {
        const at = placeOf(id);
        if (!Array.isArray(at) || path.some((part, i) => at[i] !== part)) continue;
        clearTimeout(buffers.get(id)!.timer);
        buffers.get(id)!.timer = undefined;
        setDirty(id, undefined!);
      }
      await tree.refresh([parentId(path)]);
      return null;
    },
    setLanguage: async (file, language) => tree.setLanguage(file.id, language),

    hasContent: () => true,
    async blob(file, mime) {
      const bytes = await disk.readBytes(workspaceId, channelId, placeOf(file.id));
      if (!bytes) throw new Error(`${file.name} is too big to show here.`);
      return new Blob([bytes], { type: mime });
    },
    async openText({ id }, cancelled) {
      await ready;
      const buffer = await bufferOf(id);
      if (cancelled()) return "cancelled";
      if (!buffer) return "unsupported";
      buffer.shown = true;
      const text: CodeText = {
        doc: buffer.doc, ytext: buffer.ytext, flush: async () => {},
        close: async () => {
          buffer.shown = false;
          letGo(id);
        },
      };
      return { text, readOnly: buffer.readOnly };
    },
    edited: () => {},
    dirty: (id) => !!dirty[id],
    dirtyIds: () => Object.keys(dirty).filter((id) => dirty[Number(id)]).map(Number),
    async save(id, force = false): Promise<SaveResult> {
      const buffer = buffers.get(id);
      if (!buffer || !dirty[id]) return "saved";
      const text = buffer.ytext.toString();
      const result = await disk.writeText(workspaceId, channelId, placeOf(id), text, { version: buffer.version, force });
      if (!result.saved) return result.reason;
      Object.assign(buffer, { saved: text, version: result.version });
      const at = placeOf(id);
      // It may be back on disk only now.
      if (force && Array.isArray(at)) await tree.refresh([parentId(at)]);
      looked(id, buffer);
      // Typing went on while it was written: that is unsaved again.
      if (dirty[id]) void keepDraft(id);
      else {
        clearTimeout(buffer.timer);
        buffer.timer = undefined;
        letGo(id);
      }
      return "saved";
    },
    async reload(id) {
      const buffer = buffers.get(id);
      if (!buffer) return;
      const read = await readNow(id);
      if (read) take(id, buffer, read);
      else {
        // Nothing on disk to go back to: the file goes, with its text.
        clearTimeout(buffer.timer);
        setDirty(id, undefined!);
        await disk.dropDraft(workspaceId, channelId, placeOf(id));
        tree.release(id);
      }
      letGo(id);
    },
    async diskChanged(changes) {
      if (!changes) {
        await tree.refresh();
        await Promise.all([...buffers.keys()].map(lookAgain));
        return;
      }
      const moved = changes.filter((change) => change.type !== "changed");
      if (moved.length) await tree.refresh(moved.map((change) => parentId(change.path)));
      const touched = new Set(changes.map((change) => change.path.join("/")));
      await Promise.all([...buffers.keys()].map((id) => {
        const at = placeOf(id);
        return Array.isArray(at) && at.some((_, i) => touched.has(at.slice(0, i + 1).join("/"))) ? lookAgain(id) : undefined;
      }));
    },
    async whileLeaving(leave) {
      await keepDrafts();
      paused = true;
      try {
        await leave();
      } finally {
        paused = false;
      }
    },
    fileAt: (path) => tree.fileAt(path),
    allFiles() {
      if (root === null) return Promise.resolve(tree.children(null));
      if (!listed || listed.changes !== tree.changes() || Date.now() - listed.at > listedFor)
        listed = { changes: tree.changes(), at: Date.now(), files: disk.files(workspaceId, channelId).then((all) => all.map((path) => tree.fileAt(path))) };
      return listed.files;
    },
    async closeAlone(id) {
      const at = placeOf(id);
      if (typeof at !== "number") return;
      clearTimeout(buffers.get(id)?.timer);
      setDirty(id, undefined!);
      await disk.closeFile(workspaceId, channelId, at);
    },

    // Files a fix changes are left with unsaved edits, as VS Code leaves them.
    async prepareFix(fixes) {
      const opened = await Promise.all(fixes.map(async (fix) => {
        const buffer = await bufferOf(fix.file.id);
        if (!buffer || buffer.readOnly) throw new Error(`${fix.file.name} can't be edited here.`);
        if (buffer.ytext.toString() !== fix.base) throw changedMeanwhile(fix.file.name);
        return { fix, buffer };
      }));
      return async () => {
        for (const { fix, buffer } of opened) applyChanges(buffer.doc, buffer.ytext, changesOf(fix.base, fix.edits));
      };
    },
    async exchangeText(file, from, to) {
      const buffer = await bufferOf(file.id);
      if (!buffer) throw new Error(`${file.name} can't be edited here.`);
      applyChanges(buffer.doc, buffer.ytext, [exchangeIn(file.name, buffer.ytext.toString(), from, to)]);
      const text = buffer.ytext.toString();
      letGo(file.id);
      return text;
    },
  };
}
