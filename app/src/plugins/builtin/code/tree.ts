// A code channel's file tree, loaded a folder at a time: the root first, a folder when it is opened, then the rest in
// the background while the page is idle. Changes patch the loaded folders in place, so a big project never loads or
// redraws every file in one go.
import { batch, createSignal, onCleanup } from "solid-js";
import { createStore, reconcile, unwrap } from "solid-js/store";
import type { PluginClient } from "../../../api/client";
import type { ApiValue } from "../../../api/types";
import { afterSlides } from "../../../ui/transitions";
import { createQuiet } from "../../quiet";
import { toCodeFile, type CodeFile } from "./data";

type Folder = number | null;
type Rows = { rows: Record<string, ApiValue>[] };
export type FolderStatus = "loading" | "loaded";

// About how many entries one background step asks for; a folder holding more comes whole. Each read costs about the
// same up to a few thousand entries (it scans the channel's rows), so steps are big and few.
const stepRows = 2000;
// The longest a background step waits for an idle moment, in ms.
const idleTimeout = 1000;

const keyOf = (folder: Folder) => (folder === null ? "root" : String(folder));
const folderOf = (key: string): Folder => (key === "root" ? null : Number(key));

export const sortFiles = (a: CodeFile, b: CodeFile) =>
  a.kind === b.kind ? a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }) : a.kind === "folder" ? -1 : 1;

const sameFile = (a: CodeFile, b: CodeFile) =>
  a.parentId === b.parentId && a.kind === b.kind && a.name === b.name && a.hash === b.hash && a.size === b.size && a.language === b.language;

function whenIdle(run: () => void) {
  const idle = globalThis as typeof globalThis & { requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number };
  if (idle.requestIdleCallback) idle.requestIdleCallback(run, { timeout: idleTimeout });
  else setTimeout(run, 50);
}

export interface CodeTree {
  file(id: number): CodeFile | undefined;
  // A folder's entries, sorted; empty until it is loaded.
  children(folder: Folder): CodeFile[];
  status(folder: Folder): FolderStatus | undefined;
  // The root is loaded.
  readonly loaded: boolean;
  // Every folder is loaded, so `all` is the whole project.
  readonly complete: boolean;
  readonly error: unknown;
  // Counts changes to entries: names, places and content.
  changes(): number;
  all(): CodeFile[];
  ensure(folder: Folder): Promise<void>;
  // Loads these entries and the folders above them (not those folders' other entries); resolves with the ids found.
  reveal(ids: number[]): Promise<Set<number>>;
  // Resolves once every folder is loaded. `now` skips the idle waits (a search needs the whole project).
  hydrate(now?: boolean): Promise<void>;
}

export function createCodeTree(api: PluginClient, channelId: number, options: {
  idle?: (run: () => void) => void;
  // When gathered change events are applied: after about a frame by default.
  schedule?: (run: () => void) => void;
} = {}): CodeTree {
  const idle = options.idle ?? whenIdle;
  const schedule = options.schedule ?? ((run: () => void) => setTimeout(run, 16));
  const [state, setState] = createStore<{
    files: Record<number, CodeFile>;
    folders: Record<string, { status: FolderStatus; ids: number[] }>;
    loaded: boolean;
    complete: boolean;
    error: unknown;
  }>({ files: {}, folders: {}, loaded: false, complete: false, error: undefined });
  const raw = unwrap(state);
  const [changes, setChanges] = createSignal(0);
  const changed = () => setChanges((n) => n + 1);
  // Work waits while the view is hidden. One for each kind of work: a quiet keeps only the last work asked of it.
  const shown = () => api.active?.() ?? true;
  const [quietStart, quietFill, quietFlush] = [createQuiet(shown), createQuiet(shown), createQuiet(shown)];
  let disposed = false;
  onCleanup(() => (disposed = true));
  // A view mounted hidden loads nothing until it shows.
  const ready = afterSlides().then(() => new Promise<void>((resolve) => quietStart.run(resolve)));

  // How many entries each folder holds, by the API: background steps are packed by it.
  const sizes = new Map<number, number>();
  // Folders known but not loaded, outermost first.
  const waiting: number[] = [];
  const loads = new Map<string, Promise<void>>();
  let inFlight = 0;
  // Ids patched while a load was on its way: its answer may be older than the patch, so they are patched again after.
  const replay = new Set<number>();

  // Folder lists changed in this pass, written (and sorted) once at its end.
  const drafts = new Map<string, number[]>();
  const draft = (key: string) => {
    let list = drafts.get(key);
    if (!list) drafts.set(key, (list = [...(raw.folders[key]?.ids ?? [])]));
    return list;
  };
  const settle = () => {
    for (const [key, ids] of drafts) {
      if (raw.folders[key]?.status !== "loaded") continue;
      const present = [...new Set(ids)].filter((id) => raw.files[id]);
      setState("folders", key, "ids", present.sort((a, b) => sortFiles(raw.files[a], raw.files[b])));
    }
    drafts.clear();
  };
  const isLoaded = (folder: Folder) => raw.folders[keyOf(folder)]?.status === "loaded";
  const attach = (id: number, folder: Folder) => {
    if (isLoaded(folder)) draft(keyOf(folder)).push(id);
  };
  const detach = (id: number, folder: Folder) => {
    if (!isLoaded(folder)) return;
    const list = draft(keyOf(folder));
    const at = list.indexOf(id);
    if (at >= 0) list.splice(at, 1);
  };
  const queueFolder = (file: CodeFile) => {
    if (file.kind !== "folder" || raw.folders[keyOf(file.id)]) return;
    waiting.push(file.id);
    if (raw.complete) {
      setState("complete", false);
      void hydrate();
    }
  };
  // Stores an entry; `force` keeps it even when its folder isn't loaded (an open tab's file).
  const put = (file: CodeFile, force = false) => {
    const old = raw.files[file.id];
    if (!old && !force && !isLoaded(file.parentId)) return;
    if (old && sameFile(old, file)) return;
    if (old && old.parentId !== file.parentId) detach(file.id, old.parentId);
    setState("files", file.id, old ? reconcile(file) : file);
    attach(file.id, file.parentId);
    queueFolder(file);
    changed();
  };
  const remove = (id: number) => {
    const file = raw.files[id];
    if (!file) return;
    detach(id, file.parentId);
    if (file.kind === "folder") {
      for (const child of raw.folders[keyOf(id)]?.ids ?? []) remove(child);
      setState("folders", keyOf(id), undefined!);
      drafts.delete(keyOf(id));
      sizes.delete(id);
    }
    setState("files", id, undefined!);
    changed();
  };

  const listChildren = async (folders: Folder[]) => {
    const inner = folders.filter((folder): folder is number => folder !== null);
    const asks = [
      ...(folders.includes(null) ? [api.call<Rows>("list-children", { channel_id: channelId })] : []),
      ...(inner.length ? [api.call<Rows>("list-children", { channel_id: channelId, parent_ids: JSON.stringify(inner) })] : []),
    ];
    return (await Promise.all(asks)).flatMap((answer) => answer.rows);
  };
  // A folder's answer replaces its list: entries gone from it leave, the rest are stored or updated.
  const place = (folders: Folder[], rows: Record<string, ApiValue>[]) => batch(() => {
    const lists = new Map<string, number[]>(folders.map((folder) => [keyOf(folder), []]));
    for (const row of rows) {
      const file = toCodeFile(row);
      if (row.children != null) sizes.set(file.id, Number(row.children));
      const list = lists.get(keyOf(file.parentId));
      if (!list) continue;
      list.push(file.id);
      const old = raw.files[file.id];
      if (old && sameFile(old, file)) continue;
      if (old && old.parentId !== file.parentId) detach(file.id, old.parentId);
      setState("files", file.id, old ? reconcile(file) : file);
      changed();
    }
    for (const [key, ids] of lists) {
      const kept = new Set(ids);
      for (const id of raw.folders[key]?.ids ?? []) {
        const file = raw.files[id];
        if (file && !kept.has(id) && keyOf(file.parentId) === key) remove(id);
      }
      drafts.delete(key);
      setState("folders", key, { status: "loaded", ids: [] });
      drafts.set(key, ids);
    }
    settle();
    for (const ids of lists.values()) for (const id of ids) queueFolder(raw.files[id]);
    if (lists.has("root")) setState("loaded", true);
  });
  const load = (folders: Folder[]): Promise<void> => {
    const task = (async () => {
      inFlight++;
      batch(() => {
        for (const folder of folders) if (!raw.folders[keyOf(folder)]) setState("folders", keyOf(folder), { status: "loading", ids: [] });
      });
      try {
        const rows = await listChildren(folders);
        if (!disposed) place(folders, rows);
      } catch (error) {
        setState("error", error);
        for (const folder of folders) if (raw.folders[keyOf(folder)]?.status === "loading") setState("folders", keyOf(folder), undefined!);
        throw error;
      } finally {
        inFlight--;
        for (const folder of folders) loads.delete(keyOf(folder));
        if (!inFlight && replay.size) {
          for (const id of replay) pending.add(id);
          replay.clear();
          queueFlush();
        }
      }
    })();
    for (const folder of folders) loads.set(keyOf(folder), task);
    return task;
  };
  const ensure = async (folder: Folder) => {
    await ready;
    if (isLoaded(folder)) return;
    return loads.get(keyOf(folder)) ?? load([folder]);
  };

  // The rest of the project, a few folders per idle moment, outermost first; paused while the view is hidden.
  let hydrating: Promise<void> | null = null;
  let urgent = false;
  let wake: (() => void) | null = null;
  const pause = () => new Promise<void>((resolve) => {
    wake = resolve;
    idle(() => quietFill.run(resolve));
  });
  const nextStep = () => {
    const step: number[] = [];
    let rows = 0;
    while (waiting.length && (!step.length || rows + (sizes.get(waiting[0]) ?? 0) <= stepRows)) {
      const id = waiting.shift()!;
      if (!raw.files[id] || raw.folders[keyOf(id)]) continue;
      step.push(id);
      rows += sizes.get(id) ?? 0;
    }
    return step;
  };
  const fill = async () => {
    try {
      await ensure(null);
      while (!disposed) {
        if (!urgent) await pause();
        wake = null;
        const step = nextStep();
        if (step.length) await load(step);
        else if (loads.size) await Promise.all(loads.values());
        else break;
      }
    } finally {
      // Cleared before `complete` is set, so a folder that arrives right after starts a new fill.
      hydrating = null;
      urgent = false;
    }
    if (!disposed) setState("complete", true);
  };
  const hydrate = (now = false): Promise<void> => {
    if (now) {
      urgent = true;
      wake?.();
    }
    if (raw.complete) return Promise.resolve();
    hydrating ??= fill();
    return hydrating;
  };

  // Change events, gathered for a moment and applied in one read. Text updates don't change the tree.
  const pending = new Set<number>();
  let everything = false;
  let flushing = false;
  const flush = async () => {
    flushing = false;
    try {
      if (everything) {
        everything = false;
        for (const id of Object.keys(raw.files)) pending.add(Number(id));
        const loaded = Object.keys(raw.folders).filter((key) => raw.folders[key].status === "loaded").map(folderOf);
        if (loaded.length) await load(loaded);
      }
      const ids = [...pending];
      pending.clear();
      if (!ids.length || disposed) return;
      const { rows } = await api.call<Rows>("get-files", { channel_id: channelId, ids: JSON.stringify(ids) });
      if (disposed) return;
      const found = new Map(rows.map((row) => [Number(row.id), row]));
      batch(() => {
        for (const id of ids) {
          const row = found.get(id);
          if (!row || row.deleted === true) remove(id);
          else put(toCodeFile(row));
        }
        settle();
      });
      if (inFlight) ids.forEach((id) => replay.add(id));
    } catch (error) {
      setState("error", error);
    }
  };
  const queueFlush = () => {
    if (flushing) return;
    flushing = true;
    schedule(() => quietFlush.run(() => void flush()));
  };
  onCleanup(api.onEvent((event) => {
    if (event.table !== "code_files") return;
    if (!event.ids.length) everything = true;
    for (const id of event.ids) pending.add(id);
    queueFlush();
  }));

  const reveal = async (ids: number[]) => {
    await ready;
    if (!ids.length) return new Set<number>();
    const { rows } = await api.call<Rows>("ancestors", { channel_id: channelId, ids: JSON.stringify(ids) });
    batch(() => {
      for (const row of rows) put(toCodeFile(row), true);
      settle();
    });
    const found = new Set(rows.map((row) => Number(row.id)));
    return new Set(ids.filter((id) => found.has(id)));
  };

  void ready.then(() => hydrate()).catch(() => {
    // The error is in `error`; the view shows it.
  });

  return {
    file: (id) => state.files[id],
    children(folder) {
      const list = state.folders[keyOf(folder)];
      return list?.status === "loaded" ? list.ids.map((id) => state.files[id]).filter(Boolean) : [];
    },
    status: (folder) => state.folders[keyOf(folder)]?.status,
    get loaded() { return state.loaded; },
    get complete() { return state.complete; },
    get error() { return state.error; },
    changes,
    all: () => Object.values(state.files),
    ensure,
    reveal,
    hydrate,
  };
}
