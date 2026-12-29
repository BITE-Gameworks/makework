// The file tree of a folder of this computer opened in a code view, as the shared files' tree (tree.ts) is: a folder's
// entries are read when it is opened, and again when they change on disk. Entries have no ids there, so each path gets
// a number for as long as the view is open; it stays with an entry that is renamed or moved here.
import { batch, createSignal, onCleanup } from "solid-js";
import { createStore, reconcile, unwrap } from "solid-js/store";
import type { CodeFile } from "./data";
import { sortFiles, type CodeTree, type FolderStatus } from "./tree";

type Folder = number | null;
export interface AloneFile { id: number; path: string; name: string; shown: string }

export interface FolderTree extends CodeTree {
  idAt(path: string[]): number;
  idOfAlone(number: number): number;
  // A path in the folder, or the number of a file opened alone.
  placeOf(id: number): string[] | number;
  // The entry at a path, as a file until its folder is loaded.
  fileAt(path: string[]): CodeFile;
  alone(id: number): AloneFile | undefined;
  setAlone(files: AloneFile[]): void;
  // Reads loaded folders again: these, or all.
  refresh(folders?: Folder[]): Promise<void>;
  // An entry was renamed or moved here.
  moved(from: string[], to: string[]): Promise<void>;
  setLanguage(id: number, language: string): void;
  // Shows a file that isn't on disk any more, for its unsaved text.
  keepMissing(path: string[]): void;
  // An entry kept only for its unsaved text goes, when it isn't on disk any more.
  release(id: number): void;
}

const keyOf = (folder: Folder) => (folder === null ? "root" : String(folder));
const pathKey = (path: string[]) => path.join("/");

// `list`: the entries of folders, null for one that isn't there. `hasRoot`: a folder is open, not only files.
// `keep(id)`: the entry stays although it left the disk, for its unsaved text.
export function createFolderTree(options: {
  list(folders: string[][]): Promise<({ name: string; dir: boolean }[] | null)[]>;
  hasRoot: boolean;
  keep(id: number): boolean;
}): FolderTree {
  const [state, setState] = createStore<{ files: Record<number, CodeFile>; folders: Record<string, { status: FolderStatus; ids: number[] }>; error: unknown }>({
    files: {}, folders: {}, error: undefined,
  });
  const raw = unwrap(state);
  const [changes, setChanges] = createSignal(0);
  const changed = () => setChanges((n) => n + 1);
  let disposed = false;
  onCleanup(() => (disposed = true));

  let nextId = 1;
  const ids = new Map<string, number>();
  const paths = new Map<number, string[]>();
  const alone = new Map<number, AloneFile>();
  const languages = new Map<number, string>();
  const idAt = (path: string[]) => {
    const key = pathKey(path);
    let id = ids.get(key);
    if (id === undefined) {
      id = nextId++;
      ids.set(key, id);
      paths.set(id, path);
    }
    return id;
  };
  const idOfAlone = (number: number) => {
    for (const [id, file] of alone) if (file.id === number) return id;
    const id = nextId++;
    alone.set(id, { id: number, path: "", name: "", shown: "" });
    return id;
  };
  const parentOf = (path: string[]): Folder => (path.length > 1 ? idAt(path.slice(0, -1)) : null);
  const entry = (path: string[], dir: boolean): CodeFile => {
    const id = idAt(path);
    return { id, parentId: parentOf(path), kind: dir ? "folder" : "file", name: path.at(-1)!, hash: null, size: 0, language: languages.get(id) ?? null };
  };
  const pathOf = (folder: Folder) => (folder === null ? [] : paths.get(folder) ?? []);

  const remove = (id: number) => {
    if (!raw.files[id]) return;
    for (const child of raw.folders[keyOf(id)]?.ids ?? []) remove(child);
    setState("folders", keyOf(id), undefined!);
    if (options.keep(id)) return;
    setState("files", id, undefined!);
    changed();
  };
  const place = (folder: Folder, entries: { name: string; dir: boolean }[]) => batch(() => {
    const key = keyOf(folder);
    const files = entries.map(({ name, dir }) => entry([...pathOf(folder), name], dir)).sort(sortFiles);
    const kept = new Set(files.map((file) => file.id));
    for (const id of raw.folders[key]?.ids ?? []) if (!kept.has(id) && keyOf(raw.files[id]?.parentId ?? null) === key) remove(id);
    let same = raw.folders[key]?.status === "loaded" && raw.folders[key].ids.length === files.length;
    files.forEach((file, i) => {
      const old = raw.files[file.id];
      if (old && old.kind !== file.kind) remove(file.id);
      if (same && raw.folders[key].ids[i] !== file.id) same = false;
      if (old && old.kind === file.kind && old.name === file.name && old.parentId === file.parentId) return;
      setState("files", file.id, old ? reconcile(file) : file);
      same = false;
    });
    if (same) return;
    setState("folders", key, { status: "loaded", ids: files.map((file) => file.id) });
    changed();
  });

  const show = (folder: Folder, entries: { name: string; dir: boolean }[] | null) => {
    if (entries) {
      if (folder === null && raw.error) setState("error", undefined);
      return place(folder, entries);
    }
    if (folder !== null) return remove(folder);
    setState("error", new Error("The folder isn't there any more: it was moved or deleted, or its drive isn't connected."));
    setState("folders", "root", undefined!);
  };
  // One after another, so an older answer never replaces a newer one.
  let reading: Promise<unknown> = Promise.resolve();
  const read = (folders: Folder[]): Promise<void> => {
    const task = reading.then(async () => {
      const lists = await options.list(folders.map(pathOf));
      if (!disposed) batch(() => folders.forEach((folder, i) => show(folder, lists[i])));
    });
    reading = task.catch(() => {});
    return task;
  };
  const loads = new Map<string, Promise<void>>();
  const ensure = (folder: Folder): Promise<void> => {
    const key = keyOf(folder);
    if (raw.folders[key]?.status === "loaded" || (folder === null && !options.hasRoot)) return Promise.resolve();
    let load = loads.get(key);
    if (!load) {
      setState("folders", key, { status: "loading", ids: [] });
      load = read([folder]).catch((error) => {
        setState("error", error);
        setState("folders", key, undefined!);
        throw error;
      }).finally(() => loads.delete(key));
      loads.set(key, load);
    }
    return load;
  };
  const isLoaded = (folder: Folder) => raw.folders[keyOf(folder)]?.status === "loaded";
  const refresh = async (folders?: Folder[]) => {
    if (!options.hasRoot) return;
    // Its drive may be back.
    if (!folders && !raw.folders.root) return ensure(null);
    const wanted = folders ?? [null, ...[...paths.keys()].filter((id) => raw.folders[keyOf(id)])];
    const loaded = [...new Set(wanted)].filter(isLoaded);
    if (loaded.length) await read(loaded);
  };
  const reveal = async (wanted: number[]) => {
    const found = new Set<number>();
    for (const id of wanted) {
      const path = paths.get(id);
      if (path) {
        await ensure(null);
        for (let i = 1; i < path.length && raw.files[idAt(path.slice(0, i))]?.kind === "folder"; i++) await ensure(idAt(path.slice(0, i)));
      }
      if (raw.files[id]) found.add(id);
    }
    return found;
  };

  if (options.hasRoot) void ensure(null).catch(() => {
    // The error is in `error`; the view shows it.
  });

  return {
    file: (id) => state.files[id],
    children(folder) {
      if (folder === null && !options.hasRoot) return Object.values(state.files).filter((file) => alone.has(file.id)).sort(sortFiles);
      const list = state.folders[keyOf(folder)];
      return list?.status === "loaded" ? list.ids.map((id) => state.files[id]).filter(Boolean) : [];
    },
    status: (folder) => state.folders[keyOf(folder)]?.status,
    get loaded() { return !options.hasRoot || state.folders.root?.status === "loaded"; },
    get complete() { return this.loaded; },
    get error() { return state.error; },
    changes,
    all: () => Object.values(state.files),
    ensure, reveal, refresh, idAt, idOfAlone,
    hydrate: () => ensure(null),
    placeOf: (id) => paths.get(id) ?? alone.get(id)?.id ?? [],
    fileAt: (path) => raw.files[idAt(path)] ?? entry(path, false),
    alone: (id) => alone.get(id),
    setAlone(files) {
      batch(() => {
        const wanted = new Set(files.map((file) => file.id));
        for (const [id, file] of [...alone]) if (!wanted.has(file.id)) {
          alone.delete(id);
          setState("files", id, undefined!);
        }
        for (const file of files) {
          const id = idOfAlone(file.id);
          alone.set(id, file);
          if (!raw.files[id]) setState("files", id, { id, parentId: null, kind: "file", name: file.name, hash: null, size: 0, language: null });
        }
        changed();
      });
    },
    async moved(from, to) {
      const [before, after] = [pathKey(from), pathKey(to)];
      const [oldParent, newParent] = [parentOf(from), parentOf(to)];
      batch(() => {
        for (const [key, id] of [...ids]) {
          if (key !== before && !key.startsWith(`${before}/`)) continue;
          const path = [...to, ...paths.get(id)!.slice(from.length)];
          ids.delete(key);
          ids.set(pathKey(path), id);
          paths.set(id, path);
        }
        const id = ids.get(after);
        if (id !== undefined && raw.files[id]) setState("files", id, { name: to.at(-1)!, parentId: newParent });
        changed();
      });
      await refresh([oldParent, newParent]);
      await ensure(newParent);
    },
    setLanguage(id, language) {
      languages.set(id, language);
      if (raw.files[id]) setState("files", id, "language", language);
    },
    keepMissing(path) {
      const file = entry(path, false);
      setState("files", file.id, file);
      changed();
    },
    release(id) {
      const file = raw.files[id];
      if (!file || alone.has(id)) return;
      const folder = raw.folders[keyOf(file.parentId)];
      // In a folder that isn't loaded it may well be on disk.
      if ((file.parentId === null || raw.files[file.parentId]) && (folder?.status !== "loaded" || folder.ids.includes(id))) return;
      setState("files", id, undefined!);
      changed();
    },
  };
}
