import { For, Index, Show, createEffect, createMemo, createSelector, createSignal, on, onCleanup, onMount, untrack, type Accessor } from "solid-js";
import Notice from "../../../ui/Notice";
import { copyText } from "../../../core/clipboard";
import { chordLabel, deleteKeymap, historyKeymap, renameKeymap } from "../../../core/keymap";
import ShortcutsButton from "../../ShortcutsButton";
import { codeKeymap, filesKeymap } from "./keys";
import { createStore, reconcile } from "solid-js/store";
import * as Y from "yjs";
import { userMessage } from "../../../api/client";
import { desktop, desktopError } from "../../../core/desktop";
import type { DiskPlace } from "../../../core/desktopTypes";
import { devBuild } from "../../../core/devBuild";
import { historyKeys } from "../../../core/history";
import { copyLink } from "../../../core/links";
import { narrow } from "../../../core/ui";
import { showToast } from "../../../core/notices";
import { fromBase64, liveTextRemote, toBase64 } from "../../../core/liveText";
import { ConfirmItem, RenameItem } from "../../../shell/channelMenu";
import { Icon } from "../../../theme/icons";
import Avatar from "../../../ui/Avatar";
import { DropHint, createFileDrop } from "../../../ui/FileDrop";
import HistoryControls from "../../../ui/HistoryControls";
import { PaneButton, createPanes } from "../../../ui/narrowPanes";
import ConfirmPrompt from "../../../ui/ConfirmPrompt";
import ResizeHandle from "../../../ui/ResizeHandle";
import Select from "../../../ui/Select";
import Skeleton from "../../../ui/Skeleton";
import { solidMount } from "../../solid";
import type { ChannelContext, FileContext, MenuEntry } from "../../types";
import ImageViewer from "../../../viewers/ImageViewer";
import { AudioViewer, VideoViewer } from "../../../viewers/MediaViewer";
import Markdown, { type MarkdownFiles } from "../../../markdown/Markdown";
import { resolvePath } from "../../../markdown/paths";
import { mediaType, type Media } from "../../../viewers/fileTypes";
import { entriesOf, expandZips } from "../docs/transfer";
import { codeFileType, dropCodeFile, hasCodeFile, readCodePayload } from "../codeDrag";
import { fromDrop, fromPicked } from "../../../ui/uploadTree";
import { freeName, removeFiles, restoreFiles, type CodeFile } from "./data";
import { createSuggestions, docsKey, sameDocs, suggestionChoice } from "./ai";
import { createAutoDocs } from "./autoDocs";
import DocsPanel from "./DocsPanel";
import { docsChoice } from "./docsChoice";
import type { CodeAround, OpenCode } from "./docsSpot";
import { createLinkedDocs } from "./linkedDocs";
import { createReadAhead } from "./readAhead";
import AiStatus from "./AiStatus";
import ModelSwitch from "./ModelSwitch";
import { createSuggestionModels } from "./suggestionModels";
import { aiOn } from "../../../core/ai";
import { attachFixes, attachServer, createEditor, fileOpener, inlineSource, languageOf, languages, problemsOf, setBuiltInChecks, type CodeEditor, type EditorPlace, type Problem } from "./editor";
import FindPanel from "./FindPanel";
import { findNames, folderHits, nameIndex, searchStore, type Found, type Hit, type NameEntry, type NamesFound } from "./search";
import { createChannelSource } from "./channelSource";
import { createFolderSource, type Opened } from "./folderSource";
import { ConflictPrompt, UnsavedPrompt, type Conflict, type Unsaved } from "./SavePrompts";
import { isDisk, type CodeText, type Step } from "./source";
import { createProgressive } from "../../../ui/progressive";
import { fileUri, startLsp, uriKey, type LspDiagnostic, type LspProgress, type LspSession } from "./lsp";
import { addedAt, fixedText, type FileFix } from "./fixFiles";
import type { FixTarget } from "./fixMenu";
import { positionAt, type FileEdits } from "./fixes";
import { channelIdle, codingIdle, featuresOn, forgetChannel, idleTimeChanged, noteActivity, setFeaturesOn } from "./activity";
import LanguageStatus, { type LanguageState, type LanguageStatusKind } from "./LanguageStatus";
import OutsideFile, { type OutsideTarget } from "./OutsideFile";
import { changesCompileCommand, compileCommand } from "./clangd";
import { changesSettings, serverSettings, type ServerSettings } from "./lspSettings";
import { diskFiles, treeFiles } from "./projectFiles";
import { addProject, libraryText, projectFilesChanged, reloadProject, setProjectOff, setTypeScriptPaused } from "./typescript/client";
import { canonical, libRoot } from "./typescript/projects";
import ProblemsPanel, { type ServerInstall } from "./ProblemsPanel";
import RunPanel from "./RunPanel";
import { importedProject, projectOf, rememberProject } from "./project";
import { approve, createRuns, fileCommand, isApproved, lastRun, rememberRun, runFolderEntries, type RunConfig } from "./runs";
import { codeSetting, serverFor, serverLanguages, suggestionsOn } from "./settings";
import TerminalPanel from "./TerminalPanel";
import { openTerminal, panelShown, returned, showPanel, terminals } from "./terminals";
import { findMode, saveTreeWidth, setFindMode, setTreeWidth, treeWidth, type FindMode } from "./panels";
import { importFiles } from "./transfer";
import { createTreeStop, focusTree, keepRowFocused, rowAfterDelete, treeKeys, treeRow, treeRowOf } from "../../../ui/treeKeys";
import TabClose from "./TabClose";
import "../views.css";
import "./code.css";

type Drop = { id: number | null; inside: boolean };
// A folder's own row, or (`loading`) the placeholder under an opened folder whose entries are on their way.
type TreeRow = { id: number; depth: number; loading?: boolean };
const hints: [string, string][] = [
  ["Enter in the list", "Open the file and go to its text"], ["Space in the list", "Open the file, stay in the list"],
  ["Letters in the list", "Jump to a name"], ["F2 in the editor", "Rename a symbol"],
];
const lspLanguage = (language: string) => (language === "shell" ? "shellscript" : language);
// A caret that stays this long is taken to be where the next line is written.
const caretRestMs = 500;

// What opens and closes folders and files of this computer (desktop only), for the view inside.
interface Opening {
  opened: Accessor<Opened>;
  folder(): Promise<void>;
  file(): Promise<void>;
  dropped(files: File[]): Promise<void>;
  closeFolder(): Promise<void>;
  // Reads again what is open.
  changed(): Promise<void>;
  // The next file just opened, to be shown.
  wanted: Accessor<Wanted | null>;
  shown(): void;
}
interface Wanted { at: DiskPlace; line?: number; column?: number }

// The channel's shared files, or the folder and files of this computer opened in their place on this device. Each is a
// view of its own, made anew when the other takes over.
export default function CodeView(props: { context: ChannelContext }) {
  const ctx = props.context;
  const disk = desktop?.code?.disk;
  const none: Opened = { folder: null, files: [] };
  // null until the desktop app has said it.
  const [opened, setOpened] = createSignal<Opened | null>(disk ? null : none);
  const [wanted, setWanted] = createSignal<Wanted[]>([]);
  const changed = async () => void setOpened(await disk!.opened(ctx.workspace.id, ctx.channel.id));
  if (disk) onMount(() => void changed().catch((error) => {
    setOpened(none);
    showToast(userMessage(desktopError(error)));
  }));
  const showAll = async (files: Wanted[]) => {
    await changed();
    if (files.length) setWanted((waiting) => [...waiting, ...files]);
  };
  const show = (at: DiskPlace | null) => showAll(at === null ? [] : [{ at }]);
  // Files another program opened in this window (electron/codeEditors.js), and the terminals of a window it replaced.
  const takeWaiting = async () => {
    const { files, problems, terminals: handed } = await disk!.takeWaiting(ctx.workspace.id, ctx.channel.id);
    for (const { id, state } of handed) await returned(id, state);
    if (problems.length) showToast(problems.join(" "));
    if (files.length) await showAll(files);
  };
  if (disk) onMount(() => {
    const take = () => void takeWaiting().catch((error) => showToast(userMessage(desktopError(error))));
    onCleanup(disk.onWaiting(take));
    take();
  });
  const opening: Opening | null = disk ? {
    opened: () => opened() ?? none, changed, wanted: () => wanted()[0] ?? null, shown: () => setWanted((waiting) => waiting.slice(1)),
    folder: async () => void ((await disk.pickFolder(ctx.workspace.id, ctx.channel.id)) && (await changed())),
    file: async () => show(await disk.pickFile(ctx.workspace.id, ctx.channel.id)),
    async dropped(files) {
      for (const file of files) await show(await disk.openDropped(ctx.workspace.id, ctx.channel.id, file));
    },
    closeFolder: async () => {
      await disk.closeFolder(ctx.workspace.id, ctx.channel.id);
      await changed();
    },
  } : null;
  const shown = () => {
    const { folder, files } = opened() ?? none;
    return folder ? `folder:${folder.gone}:${folder.path}` : files.length ? "files" : "shared";
  };
  return (
    <Show when={opened()} fallback={<Skeleton kind="document" header={false} />}>
      <Show when={shown()} keyed>{(which) => <FilesView context={ctx} opening={opening} local={which !== "shared"} />}</Show>
    </Show>
  );
}

function FilesView(props: { context: ChannelContext; opening: Opening | null; local: boolean }) {
  const ctx = props.context;
  const api = ctx.api;
  const { opening } = props;
  const place = `${ctx.workspace.id}:${ctx.channel.id}`;
  const fail = (e: unknown) => setError(userMessage(desktopError(e)));
  const source = props.local
    ? createFolderSource({ disk: desktop!.code!.disk, workspaceId: ctx.workspace.id, channelId: ctx.channel.id, place, opened: opening!.opened, onError: (e) => fail(e) })
    : createChannelSource(ctx, place, (e) => fail(e), (id, text) => {
      // The run folder can hold a text that was never saved (undone since): no change of the tree corrects it.
      if (inFolder?.id === id && inFolder.text !== text) syncSoon();
    });
  const disk = isDisk(source) ? source : null;
  const openFolder = disk ? opening!.opened().folder : null;
  const { tree } = source;
  // How a name is spelled in the folder the channel's tools work in, and in a file:// address of it.
  const runName = source.diskName;
  const uriName = (file: CodeFile) => runName(file).toLowerCase();
  // Someone coded in this channel just now: its language features keep running (activity.ts).
  const coded = () => noteActivity(place);
  const [open, setOpen] = createSignal<number[]>(source.remembered.open);
  const [active, setActive] = createSignal<number | null>(open().at(-1) ?? null);
  // Narrow: the explorer opens over the editor and closes once a file is opened.
  const panes = createPanes<"explorer">();
  createEffect(on(active, () => panes.close(), { defer: true }));
  const [error, setError] = createSignal("");
  const [notice, setNotice] = createSignal("");
  const [editorReady, setEditorReady] = createSignal(false);
  const [loading, setLoading] = createSignal(false);
  const [unsupported, setUnsupported] = createSignal(false);
  // A file whose content is on other devices only: fetched on open.
  const [missing, setMissing] = createSignal<"fetching" | "unavailable" | null>(null);
  // A picture, sound or video shown in its viewer instead of the editor.
  const [media, setMedia] = createSignal<{ kind: Media; file: FileContext } | null>(null);
  const [previewing, setPreviewing] = createSignal(false);
  const [position, setPosition] = createSignal({ line: 1, column: 1 });
  // Opened folders, remembered per channel; the others start closed, so opening a project shows its top level.
  const [expanded, setExpanded] = createStore<Record<number, boolean>>(Object.fromEntries(source.remembered.expanded.map((id) => [id, true])));
  const [renaming, setRenaming] = createSignal<number | null>(null);
  const [drop, setDrop] = createSignal<Drop | null>(null);
  const [importing, setImporting] = createSignal<string | null>(null);
  const [tick, setTick] = createSignal(0);
  // The file just added, which opens once it is named: its extension says what type it is.
  let created: number | null = null;
  // Files of this computer are the person's own, whatever their role in the workspace.
  const canEdit = () => source.local || ctx.can("edit_content");
  // Why the open file can't be saved, for a file of this computer.
  const [readOnly, setReadOnly] = createSignal<string | null>(null);
  const [unsaved, setUnsaved] = createSignal<Unsaved | null>(null);
  const [conflict, setConflict] = createSignal<Conflict | null>(null);
  // Desktop only: the channel's run folder, language servers, Run and terminals.
  const tools = !!desktop?.code;
  const runs = createRuns(api, ctx.channel.id);
  const [folder, setFolder] = createSignal<string | null>(openFolder?.path ?? null);
  const [lspNote, setLspNote] = createSignal("");
  const [lspInstall, setLspInstall] = createSignal<ServerInstall | null>(null);
  // The C++ standard library, where clangd runs without one (`c`: without C's headers too).
  const [lacking, setLacking] = createSignal<ServerInstall & { c: boolean; removed?: boolean } | null>(null);
  // Each language server's state, for the status bar: what runs it, whether it is busy, what it last said.
  const [serverStates, setServerStates] = createStore<Record<string, { status: LanguageStatusKind; program?: string; progress: LspProgress | null; message: string }>>({});
  const [ownProblems, setOwnProblems] = createSignal<Problem[]>([]);
  const [lspProblems, setLspProblems] = createStore<Record<string, Problem[]>>({});
  const [confirming, setConfirming] = createSignal<RunConfig | null>(null);
  // The run folder holds the channel's files (its first sync waits until the whole tree is loaded). An open folder is
  // the files themselves.
  const [synced, setSynced] = createSignal(!!openFolder && !openFolder.gone);
  createEffect(() => { if (tree.error && !source.local) fail(tree.error); });

  const fileOf = (id: number) => tree.file(id);
  const ancestors = (id: number) => {
    const result: number[] = [];
    for (let at = fileOf(id)?.parentId; at != null && !result.includes(at); at = fileOf(at)?.parentId) result.push(at);
    return result;
  };
  const namesOf = (file: CodeFile, name: (file: CodeFile) => string) => [...ancestors(file.id).reverse().map((id) => fileOf(id)).filter((each) => !!each).map(name), name(file)];
  const pathOf = (file: CodeFile) => source.alone(file)?.shown ?? (disk ? disk.pathOf(file) : namesOf(file, (each) => each.name)).join("/");
  // Where a file is in the folder the channel's tools work in.
  const segmentsOf = (file: CodeFile) => (disk ? disk.pathOf(file) : namesOf(file, runName));
  // Where the editor says a file is: in the run folder on desktop, else at a project-shaped address of the channel's
  // own, so imports between its files resolve the same way.
  const ownRoot = `/makework/${ctx.workspace.id}/${ctx.channel.id}`;
  const projectRoot = () => folder() ?? ownRoot;
  const uriFor = (file: CodeFile) => fileUri(source.alone(file)?.path ?? `${projectRoot()}/${segmentsOf(file).join("/")}`);
  // The entry at a path, in the folders loaded so far; `name` spells an entry's name as the path does.
  const entryIn = (segments: string[], name: (file: CodeFile) => string = (file) => file.name) => {
    let found: CodeFile | undefined;
    for (const segment of segments) {
      if (found && found.kind !== "folder") return undefined;
      found = tree.children(found?.id ?? null).find((file) => name(file) === segment);
      if (!found) return undefined;
    }
    return found;
  };
  // The same, loading the folders on the way.
  const entryAt = async (segments: string[], name: (file: CodeFile) => string = (file) => file.name) => {
    let parent: CodeFile | undefined;
    for (const segment of segments) {
      if (parent && parent.kind !== "folder") return undefined;
      await tree.ensure(parent?.id ?? null);
      parent = tree.children(parent?.id ?? null).find((file) => name(file) === segment);
      if (!parent) return undefined;
    }
    return parent;
  };
  // A file by its run folder address, as `uriKey` gives it; `fileAtUri` loads the folders on the way.
  const segmentsAtKey = (key: string) => {
    const prefix = `${uriKey(fileUri(projectRoot()))}/`;
    return key.startsWith(prefix) ? key.slice(prefix.length).split("/") : null;
  };
  const fileAtKey = (key: string) => {
    const segments = segmentsAtKey(key);
    const file = segments ? entryIn(segments, uriName) : undefined;
    return file?.kind === "file" ? file : undefined;
  };
  const fileAtUri = async (uri: string) => {
    const segments = segmentsAtKey(uriKey(uri));
    if (!segments) return undefined;
    // Names that differ only in case are different files, except where the server spells them its own way.
    const spelled = decodeURIComponent(uri).split("/").slice(-segments.length);
    const file = (await entryAt(spelled, runName)) ?? (await entryAt(segments, uriName));
    return file?.kind === "file" ? file : undefined;
  };
  const rows = createMemo(() => {
    const result: TreeRow[] = [];
    const walk = (parent: number | null, depth: number) => {
      for (const file of tree.children(parent)) {
        result.push({ id: file.id, depth });
        if (file.kind !== "folder" || !expanded[file.id]) continue;
        if (tree.status(file.id) === "loaded") walk(file.id, depth + 1);
        else result.push({ id: file.id, depth: depth + 1, loading: true });
      }
    };
    walk(null, 0);
    return result;
  }, [], { equals: (a, b) => a.length === b.length && a.every((row, i) => row.id === b[i].id && row.depth === b[i].depth && row.loading === b[i].loading) });
  const shownRows = createProgressive(rows, { from: "start", first: 200 });
  let viewBox!: HTMLDivElement;
  let treeBox: HTMLDivElement | undefined;
  let tabsBox: HTMLDivElement | undefined;
  createEffect(on(active, () => tabsBox?.querySelector(".code-tab.active")?.scrollIntoView({ block: "nearest", inline: "nearest" }), { defer: true }));
  // Opened folders load when they come into view (remembered ones too, once the folders above them have loaded).
  createEffect(() => {
    for (const row of rows()) if (row.loading && !tree.status(row.id)) void tree.ensure(row.id).catch(fail);
  });
  const selected = () => (active() === null ? undefined : fileOf(active()!));
  // The row being named is drawn, however long the list is.
  createEffect(() => {
    const id = renaming();
    const row = id === null ? undefined : rows().find((each) => each.id === id && !each.loading);
    if (row) shownRows.reveal(row);
  });

  const setTabs = (ids: number[]) => {
    setOpen(ids);
    source.rememberOpen(ids);
  };
  const select = (id: number) => {
    if (!open().includes(id)) setTabs([...open(), id]);
    setActive(id);
  };
  const closeTab = (id: number) => {
    const next = open().filter((openId) => openId !== id);
    setTabs(next);
    if (active() === id) setActive(next.at(-1) ?? null);
  };
  // Asks about the unsaved ones of these files first; shared files save themselves.
  const afterSaving = (ids: number[], then: () => void) => {
    const asked = disk ? ids.filter(disk.dirty) : [];
    if (!disk || !asked.length) return then();
    setUnsaved({
      names: asked.map((id) => fileOf(id)?.name ?? "A file"),
      async save() {
        for (const id of asked) if (!(await saveFile(id))) return false;
        return true;
      },
      then,
    });
  };
  const close = (id: number, event?: MouseEvent) => {
    event?.stopPropagation();
    afterSaving([id], () => void run(async () => {
      const file = fileOf(id);
      if (!disk || !file) return closeTab(id);
      if (source.alone(file)) {
        await disk.closeAlone(id);
        closeTab(id);
        return opening!.changed();
      }
      if (disk.dirty(id)) await disk.reload(id);
      closeTab(id);
    }));
  };
  // Remembered tabs are loaded with the folders above them; files deleted since, or by someone else later, leave the tabs.
  const [revealed, setRevealed] = createSignal(false);
  onMount(() => void (async () => {
    const waiting = await source.ready;
    if (waiting.some((id) => !open().includes(id))) setTabs([...new Set([...open(), ...waiting])]);
    await tree.reveal(open());
    if (disk && active() === null) setActive(open().at(-1) ?? null);
    setRevealed(true);
  })().catch(fail));
  // A file just opened shows in a tab, once its view is this one.
  let gone = false;
  onCleanup(() => (gone = true));
  const showWanted = async ({ at, line, column }: Wanted) => {
    const id = disk!.idAt(at);
    if (!(await tree.reveal([id])).has(id)) {
      // Another program can have made it a moment ago.
      await disk!.diskChanged();
      await tree.reveal([id]);
    }
    const file = gone ? undefined : fileOf(id);
    if (!file) return;
    setOutside(null);
    if (line) openAt(file, line, column ?? 1);
    else goTo(id);
  };
  createEffect(() => {
    const next = disk && revealed() ? opening!.wanted() : null;
    if (next) void showWanted(next).catch(fail).finally(() => !gone && opening!.wanted() === next && opening!.shown());
  });
  createEffect(() => {
    // The tabs of a folder that is gone wait for it.
    if (!revealed() || openFolder?.gone || (disk && tree.error)) return;
    const present = open().filter((id) => fileOf(id)?.kind === "file");
    if (present.length !== open().length) setTabs(present);
    if (active() !== null && !present.includes(active()!)) setActive(present.at(-1) ?? null);
  });

  const run = async (action: () => Promise<unknown>) => {
    setError("");
    try { await action(); } catch (e) { fail(e); }
  };
  const rememberFolders = () => source.rememberExpanded(Object.keys(expanded).map(Number));
  const setFolderOpen = (id: number, on: boolean) => {
    setExpanded(id, on || undefined!);
    rememberFolders();
    if (on) void tree.ensure(id).catch(fail);
  };
  const expand = (id: number | null) => id !== null && !expanded[id] && setFolderOpen(id, true);

  const record = (label: string, icon: string, step: Step | null) => void (step && ctx.history.push({ label, icon, undo: step.undo, redo: step.redo }));
  // Adds an empty file or a folder, and has it named in its row.
  const add = (kind: "file" | "folder", parentId: number | null) => run(async () => {
    await tree.ensure(parentId);
    const name = freeName(kind === "file" ? "New file" : "New folder", tree.children(parentId).map((file) => file.name));
    const { id, ...step } = await (kind === "file" ? source.addFile(parentId, name) : source.addFolder(parentId, name));
    record(kind === "file" ? "Add file" : "Add folder", "add", step);
    expand(parentId);
    if (kind === "file") created = id;
    setRenaming(id);
  });
  // A file dragged in from another code channel (or this one in another workspace) is copied here, Shift moves it.
  const takeFrom = (event: DragEvent, parentId: number | null) => {
    const payload = readCodePayload(event.dataTransfer);
    if (!payload || source.local || (payload.workspaceId === ctx.workspace.id && payload.channelId === ctx.channel.id)) return false;
    void run(async () => {
      const id = await dropCodeFile(payload, { workspaceId: ctx.workspace.id, channelId: ctx.channel.id, type: "code", parentId }, event.shiftKey);
      ctx.history.push({ label: "Copy file", icon: "add", undo: () => removeFiles(api, [id]), redo: () => restoreFiles(api, [id]) });
      expand(parentId);
    });
    return true;
  };
  const rename = async (file: CodeFile, name: string) => {
    if (!name || name === file.name) return;
    record("Rename", "rename", await source.rename({ ...file }, name));
    reopenMoved(file.id);
  };
  // What was typed in a row's name field, empty to keep the name. `toEditor`: a new file takes the keyboard once it is open.
  const nameEntry = (id: number, name: string, toEditor: boolean) => run(async () => {
    const isNew = created === id;
    if (isNew) created = null;
    try {
      const file = fileOf(id);
      if (file) await rename(file, name);
    } finally {
      if (isNew && fileOf(id)) {
        if (toEditor) reveal = { id, offset: 0, length: 0 };
        select(id);
      }
    }
  });
  // Whether an entry is this one, or in this folder.
  const isIn = (id: number, folder: number) => id === folder || ancestors(id).includes(folder);
  // Files with unsaved edits: this one, or those in this folder.
  const unsavedIn = (file: CodeFile) => disk?.dirtyIds().filter((id) => isIn(id, file.id)) ?? [];
  const deleteQuestion = (file: CodeFile) => {
    const what = file.kind === "folder" ? `the folder "${file.name}" and everything in it` : `"${file.name}"`;
    if (!source.local) return `Delete ${what}? Undo brings it back.`;
    const unsaved = unsavedIn(file).length;
    const lost = !unsaved ? "" : file.kind === "file" ? " Its unsaved changes are lost." : ` ${unsaved === 1 ? "One file in it has" : `${unsaved} files in it have`} unsaved changes, which are lost.`;
    return `Move ${what} to the trash? You can restore it from there.${lost}`;
  };
  // The keyboard goes on from the row after it.
  const remove = async (file: CodeFile) => {
    const all = rows();
    const next = rowAfterDelete(all.map((row) => row.depth), all.findIndex((row) => row.id === file.id));
    if (next === null || !focusRow(all[next].id)) treeBox?.focus();
    record(file.kind === "folder" ? "Delete folder" : "Delete file", "delete", await source.remove(file));
  };
  const moveTo = async (file: CodeFile, parentId: number | null) => {
    if (file.parentId === parentId) return;
    record("Move", "forward", await source.move({ ...file }, parentId));
    reopenMoved(file.id);
    expand(parentId);
  };
  const move = (id: number, parentId: number | null) => run(async () => {
    const file = fileOf(id);
    if (file && (parentId === null || !isIn(parentId, id))) await moveTo(file, parentId);
  });

  // What Cut or Copy took in the list, to be pasted.
  const [held, setHeld] = createSignal<{ id: number; name: string; cut: boolean } | null>(null);
  const isCut = createSelector(() => (held()?.cut ? held()!.id : null));
  const hold = (file: CodeFile, cut: boolean) => setHeld({ id: file.id, name: file.name, cut });
  // Pastes into a folder, beside a file, or (null) at the top.
  const pasteAt = async (at: CodeFile | null) => {
    const taken = held();
    if (!taken) return;
    const file = fileOf(taken.id);
    if (!file) {
      setHeld(null);
      throw new Error(`"${taken.name}" isn't there any more.`);
    }
    // On the very folder that was taken, it goes beside it.
    const parentId = at?.kind === "folder" && at.id !== file.id ? at.id : at?.parentId ?? null;
    if (parentId !== null && isIn(parentId, file.id)) throw new Error(`The folder "${file.name}" can't be pasted into itself.`);
    if (taken.cut) {
      await moveTo(file, parentId);
      setHeld(null);
      return setArriving({ id: file.id, parentId });
    }
    const unsaved = unsavedIn(file).length;
    const { id, ...step } = await source.copy({ ...file }, parentId);
    record(file.kind === "folder" ? "Copy folder" : "Copy file", "copy", step);
    expand(parentId);
    setArriving({ id, parentId });
    if (unsaved) showToast(`The copy has the saved ${file.kind === "file" ? "text" : "files"}, without your unsaved changes.`);
  };
  // One after another, so each copy sees the names of those before it.
  let pasting: Promise<unknown> = Promise.resolve();
  const paste = (at: CodeFile | null) => (pasting = pasting.then(() => run(() => pasteAt(at))));
  // Something just pasted, whose row gets the keyboard once it shows there, if the list still has it.
  const [arriving, setArriving] = createSignal<{ id: number; parentId: number | null } | null>(null);
  createEffect(() => {
    const at = arriving();
    if (!at || fileOf(at.id)?.parentId !== at.parentId || !rows().some((row) => row.id === at.id)) return;
    setArriving(null);
    const active = document.activeElement;
    // Once this update is over: the row becomes the tab stop only then.
    if (!active || active === document.body || treeBox?.contains(active)) queueMicrotask(() => focusRow(at.id));
  });
  // Where a file is on this computer; a shared one, in the channel.
  const copyPath = (file: CodeFile) => copyText(source.alone(file)?.path
    ?? (openFolder ? [openFolder.path, ...segmentsOf(file)].join(desktop!.platform === "win32" ? "\\" : "/") : pathOf(file)), "Path copied");

  let filePicker!: HTMLInputElement;
  let folderPicker!: HTMLInputElement;
  let importParent: number | null = null;
  const pickImport = (parent: number | null, folder: boolean) => {
    importParent = parent;
    (folder ? folderPicker : filePicker).click();
  };
  const runImport = (picked: ReturnType<typeof fromPicked>, parent: number | null) => run(async () => {
    setNotice("");
    const given = entriesOf(picked);
    const project = tools ? await importedProject(given) : null;
    const entries = await expandZips(given);
    if (!entries.length) return setNotice("Nothing to import.");
    setImporting(`Importing 0 of ${entries.length} files...`);
    try {
      const childrenOf = async (folder: number | null) => {
        await tree.ensure(folder);
        return tree.children(folder);
      };
      const result = await importFiles(api, ctx.workspace.id, ctx.channel.id, parent, entries, childrenOf, (done, total) => setImporting(`Importing ${done} of ${total} files...`));
      const ids = result.ids;
      if (ids.length) ctx.history.push({ label: `Import ${ids.length} items`, icon: "upload", undo: () => removeFiles(api, ids), redo: () => restoreFiles(api, ids) });
      expand(parent);
      const moved = project && project !== projectOf(place) ? ` New terminals start in ${project}.` : "";
      if (project) rememberProject(place, project);
      setNotice((result.failed ? `Imported ${ids.length} items; ${result.failed} skipped (name already used or failed).` : `Imported ${ids.length} items.`) + moved);
    } finally { setImporting(null); }
  });
  // On desktop what is dropped opens in place; only a .zip has to be unpacked into the channel.
  const onlyZips = (files: File[]) => files.length > 0 && files.every((file) => /\.zip$/i.test(file.name));
  const openDropped = (files: File[]) => {
    if (onlyZips(files)) return setError("A .zip can't be opened in place. Unpack it first, then open its folder.");
    leaveFolder(() => opening!.dropped(files));
  };
  const fileDrop = createFileDrop((data) => {
    const files = [...data.files];
    if (opening && (source.local || !onlyZips(files))) return openDropped(files);
    if (!canEdit()) return;
    void fromDrop(data).then((tree) => runImport(tree, null), fail);
  });
  createEffect(() => { if (notice()) { const timer = setTimeout(() => setNotice(""), 6000); onCleanup(() => clearTimeout(timer)); } });

  // Files opened alone have no folder to add to.
  const canHold = !source.local || !!openFolder;
  const addEntries = (parentId: number | null): MenuEntry[] => [
    { label: "New file", icon: "add", disabled: !canEdit(), action: () => void add("file", parentId) },
    { label: "New folder", icon: "folder-add", disabled: !canEdit(), action: () => void add("folder", parentId) },
  ];
  const pasteEntry = (at: CodeFile | null): MenuEntry => ({ label: "Paste", icon: "paste", disabled: !canEdit() || !held(), action: () => void paste(at) });
  const menu = (event: MouseEvent, file: CodeFile) => ctx.openContextMenu(event, source.alone(file) ? [
    { label: "Copy path", icon: "copy", action: () => void copyPath(file) },
    { label: "Close file", icon: "close", action: () => close(file.id) },
  ] : [
    ...addEntries(file.kind === "folder" ? file.id : file.parentId),
    ...(file.kind === "folder" && !source.local ? [{ label: opening ? "Copy into this folder" : "Import into this folder", icon: "upload", disabled: !canEdit(), items: [
      { label: opening ? "Copy files..." : "Import files...", icon: "upload", action: () => pickImport(file.id, false) },
      { label: opening ? "Copy a folder..." : "Import a folder...", icon: "folder-upload", action: () => pickImport(file.id, true) },
    ] }] : []),
    "separator",
    { label: "Cut", icon: "cut", disabled: !canEdit(), action: () => hold(file, true) },
    { label: "Copy", icon: "copy", disabled: !canEdit(), action: () => hold(file, false) },
    pasteEntry(file),
    "separator",
    { label: "Copy path", icon: "copy", action: () => void copyPath(file) },
    ...(canEdit() ? [{ render: () => <RenameItem label="Rename" value={file.name} clean={(name) => name.trim()} onSave={(name) => rename(file, name)} /> }] : []),
    ...(file.kind === "file" && !source.local ? [{ label: "Copy link", icon: "link", action: () => copyLink(ctx.linkTo({ kind: "file", id: file.id })) }] : []),
    ...(canEdit() ? ["separator" as const, { render: () => <ConfirmItem label={file.kind === "folder" ? "Delete with contents" : "Delete"} question={deleteQuestion(file)} onConfirm={() => remove(file)} /> }] : []),
  ] as MenuEntry[]);

  // Opens and closes what the view shows. A folder that takes the place of another asks about unsaved files first.
  const inFolderUnsaved = () => disk?.dirtyIds().filter((id) => { const file = fileOf(id); return file && !source.alone(file); }) ?? [];
  const leaveFolder = (leave: () => Promise<void>) => afterSaving(inFolderUnsaved(), () => void run(() => (disk ? disk.whileLeaving(leave) : leave())));
  const pickFolder = () => leaveFolder(opening!.folder);
  const pickFile = () => void run(opening!.file);
  const closeFolder = () => leaveFolder(opening!.closeFolder);
  const openMenu = (event: MouseEvent) => ctx.openContextMenu(event, [
    { label: "Open folder...", icon: "folder", action: pickFolder },
    { label: "Open file...", icon: "code-file", action: pickFile },
    ...(openFolder ? ["separator" as const, { label: `Close ${openFolder.name}`, icon: "close", action: closeFolder }] : []),
  ] as MenuEntry[]);

  // The open file's text. Shared files are saved shortly after typing stops and at once when the file is left.
  let host!: HTMLDivElement;
  // The view is closed.
  let left = false;
  let editor: CodeEditor | undefined;
  let current: { file: CodeFile; live: CodeText; stop: () => void } | undefined;
  let stopSelection: (() => void) | undefined;
  let reveal: { id: number; offset: number; length: number } | null = null;
  let revealLine: { id: number; line: number; column: number } | null = null;
  // The file about to open that shows its menu of fixes at the caret.
  let fixing: number | null = null;
  let lspClose: (() => void) | undefined;
  let seq = 0;
  // Files edited here keep their text open while another tab shows, and with it what can be undone. The others close: the
  // text of a file nobody ever edited isn't stored, so merging what an agent writes over the file would double it.
  const kept = new Map<number, CodeText>();
  // Where the caret was in each tab, so a file comes back as it was left.
  const places = new Map<number, EditorPlace>();
  createEffect(() => {
    const tabs = new Set(open());
    for (const id of places.keys()) if (!tabs.has(id)) places.delete(id);
    for (const [id, text] of kept) {
      // The one in the editor closes with it.
      if (tabs.has(id) || current?.file.id === id) continue;
      kept.delete(id);
      void text.close().catch(fail);
    }
  });
  // The file the last openText was for.
  let openingId: number | undefined;
  // Saves a file, and tells the language servers. False when it changed on disk since, which is asked about.
  const saveFile = async (id: number, force = false): Promise<boolean> => {
    if (!canEdit()) return true;
    const uri = current?.file.id === id ? editor?.uri() : null;
    try {
      const result = await source.save(id, force);
      if (result !== "saved") {
        setConflict({ id, name: fileOf(id)?.name ?? "The file", reason: result });
        return false;
      }
    } catch (e) {
      fail(e);
      return false;
    }
    if (uri && disk) for (const session of sessions.values()) void session.then((started) => started?.saved(uri));
    return true;
  };
  // A file of this computer renamed or moved here is at another address: the editor and the servers open it there.
  const reopenMoved = (id: number) => {
    const shown = current?.file;
    if (disk && shown && (shown.id === id || ancestors(shown.id).includes(id))) void openText(fileOf(shown.id)!);
  };
  const closeText = async () => {
    stopSelection?.();
    stopSelection = undefined;
    lspClose?.();
    lspClose = undefined;
    const shown = editor?.uri();
    if (shown) attachFixes(shown, null);
    const last = current;
    const id = last?.file.id;
    const hasTab = !left && id !== undefined && open().includes(id);
    const place = hasTab && editor?.place();
    if (place) places.set(id, place);
    const keep = hasTab && editor?.hasSteps();
    current = undefined;
    editor?.closeModel();
    if (!last) return;
    last.stop();
    if (keep) kept.set(last.file.id, last.live);
    else kept.delete(last.file.id);
    await (keep ? last.live.flush() : last.live.close());
    if (!source.local) await saveFile(last.file.id);
  };
  // SVG and markdown files can be previewed as what they show, following the text as it changes.
  const previewKind = () => {
    const name = selected()?.name ?? "";
    return mediaType(name)?.mime === "image/svg+xml" ? "svg" : /\.(md|markdown)$/i.test(name) ? "markdown" : null;
  };
  const liveText = () => {
    tick();
    return current?.file.id === active() ? current.live.ytext.toString() : "";
  };
  const previewOn = () => previewing() && !!previewKind() && !unsupported() && !missing();
  const svgPreview = createMemo<FileContext | null>(() => {
    if (!previewOn() || previewKind() !== "svg") return null;
    const blob = new Blob([liveText()], { type: "image/svg+xml" });
    return { name: selected()?.name ?? "image.svg", mimeType: blob.type, size: blob.size, read: async () => blob };
  });
  const shownImage = () => (media()?.kind === "image" ? media()!.file : svgPreview());
  const markdownShown = () => previewOn() && previewKind() === "markdown";
  const blank = () => !selected() || unsupported() || !!missing() || !!media() || previewOn();

  // A previewed document's relative links: images from the channel's files, and other files opened here.
  const fileAt = async (href: string) => {
    const from = selected();
    const target = from && resolvePath(pathOf(from), href);
    const file = target ? await entryAt(target.split("/")) : undefined;
    return file?.kind === "file" ? file : undefined;
  };
  let previewUrls: string[] = [];
  const freePreviewUrls = () => { previewUrls.forEach((u) => URL.revokeObjectURL(u)); previewUrls = []; };
  createEffect(on(active, freePreviewUrls));
  onCleanup(freePreviewUrls);
  const markdownFiles: MarkdownFiles = {
    image: async (href) => {
      const file = await fileAt(href);
      const type = file && mediaType(file.name);
      if (!file || !source.hasContent(file) || type?.kind !== "image") return null;
      const url = URL.createObjectURL(await source.blob(file, type.mime));
      previewUrls.push(url);
      return url;
    },
    open: (href) => {
      void fileAt(href).then((file) => file && select(file.id), fail);
    },
  };
  const share = () => {
    const at = editor?.selection();
    const live = current;
    if (!at || !live || source.local) return ctx.presence.set(null);
    const encode = (index: number) => toBase64(Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(live.live.ytext, index)));
    ctx.presence.set({ file: live.file.id, a: encode(at.anchor), h: encode(at.head) });
  };
  const openText = async (file: CodeFile) => {
    const mine = ++seq;
    openingId = file.id;
    coded();
    await closeText();
    // Another file was opened while the last one was saved, and may show already.
    if (mine !== seq) return;
    setUnsupported(false);
    setMissing(null);
    setMedia(null);
    setReadOnly(null);
    setLoading(true);
    try {
      if (tools && !source.local && folder() === null) setFolder(await desktop!.code!.folder(ctx.workspace.id, ctx.channel.id).catch(() => null));
      const type = mediaType(file.name);
      if (type && type.mime !== "image/svg+xml" && source.hasContent(file)) {
        const shown = { ...file };
        return setMedia({ kind: type.kind, file: { name: file.name, mimeType: type.mime, size: file.size, read: () => source.blob(shown, type.mime) } });
      }
      const opened = await source.openText(file, () => mine !== seq, () => {
        setMissing("fetching");
        setLoading(false);
      });
      if (mine !== seq) return void (typeof opened === "object" && !kept.has(file.id) && (await opened.text.close()));
      if (opened === "cancelled") return;
      if (opened === "unavailable") return setMissing("unavailable");
      setMissing(null);
      if (opened === "unsupported") return setUnsupported(true);
      const live = opened.text;
      const editable = canEdit() && !opened.readOnly;
      setReadOnly(opened.readOnly);
      const updated = (_update: Uint8Array, origin: unknown) => {
        setTick((n) => n + 1);
        if (origin === "seed" || origin === liveTextRemote) return;
        coded();
        source.edited(file, live);
      };
      current = { file, live, stop: () => live.doc.off("update", updated) };
      editor?.openModel(file, live.ytext, !editable, uriFor(file));
      const place = places.get(file.id);
      if (place) editor?.restore(place);
      if (editable) attachFixes(editor!.uri()!, fixTarget);
      const connected = connectServer(file, live, mine);
      live.doc.on("update", updated);
      stopSelection = editor?.onSelection(() => {
        setPosition(editor!.position());
        share();
        coded();
      });
      setPosition(editor?.position() ?? { line: 1, column: 1 });
      if (reveal?.id === file.id) { editor?.reveal(reveal.offset, reveal.length); reveal = null; }
      if (revealLine?.id === file.id) { editor?.revealLine(revealLine.line, revealLine.column); revealLine = null; }
      if (fixing === file.id) void connected.then(() => mine === seq && editor?.quickFix());
      fixing = null;
    } catch (e) { fail(e); } finally {
      if (mine === seq) {
        setLoading(false);
        if (document.activeElement === viewBox) focusText();
      }
    }
  };
  // The keyboard goes to the open text. While there is none to type in, the view has it, so its shortcuts go on working.
  const focusText = () => (current && !blank() ? editor?.focus() : viewBox.focus({ preventScroll: true }));
  const goTo = (id: number) => {
    viewBox.focus({ preventScroll: true });
    if (active() !== id) select(id);
    else if (!loading()) focusText();
  };
  const stepFile = (by: 1 | -1) => {
    const ids = open();
    if (ids.length) goTo(ids[(ids.indexOf(active()!) + by + ids.length) % ids.length]);
  };
  // The keyboard goes to the text, so Ctrl+Z is the file's own. By touch it doesn't: that would bring up the on-screen one.
  const pressTab = (id: number, event: MouseEvent) => ((event as PointerEvent).pointerType === "touch" ? setActive(id) : goTo(id));
  const closeShown = () => {
    if (active() === null) return;
    viewBox.focus({ preventScroll: true });
    close(active()!);
  };

  // The run folder: a copy of the channel's files on this computer (the open file with its newest text), written
  // once the whole tree has loaded in the background, again shortly after it changes, and right before a Run or a
  // search (`now`: those load the rest of the tree at once).
  // `texts`: files just changed, whose new content the tree doesn't have yet.
  const syncFolder = async (now = false, texts?: Map<number, string>) => {
    if (source.local) return { missing: 0 };
    await tree.hydrate(now);
    inFolder = current && { id: current.file.id, text: current.live.ytext.toString() };
    const entries = runFolderEntries(tree.all(), (file) => (inFolder?.id === file.id ? inFolder.text : texts?.get(file.id)));
    const result = await desktop!.code!.sync(ctx.workspace.id, ctx.channel.id, entries);
    setFolder(result.folder);
    setSynced(true);
    return result;
  };
  // The open file's text as the run folder last got it.
  let inFolder: { id: number; text: string } | undefined;
  let syncTimer: ReturnType<typeof setTimeout> | undefined;
  const syncSoon = () => {
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => void syncFolder().catch(fail), untrack(synced) ? 1500 : 0);
  };
  createEffect(on([() => tree.complete, tree.changes], ([complete]) => tools && !source.local && complete && syncSoon()));
  // Language servers read the project from the run folder, so the open file connects to one once it is written.
  createEffect(on(synced, (ready) => {
    if (ready && current && !lspClose) connectServer(current.file, current.live, seq);
  }, { defer: true }));

  // Language servers, one per kind started when a file of its language opens; they stop when the view closes.
  const sessions = new Map<string, Promise<LspSession | null>>();
  const diagnostics = new Map<string, { uri: string; list: LspDiagnostic[] }>();
  // What servers ask for (workspace/configuration), by server: the VS Code extensions' defaults (lspSettings.ts).
  const settingsOf = new Map<string, ServerSettings>();
  const readSettings = async (serverId: string) => {
    settingsOf.set(serverId, await serverSettings(serverId, folder()!, diskFiles(ctx.workspace.id, ctx.channel.id), desktop!.platform === "win32"));
  };
  const sessionFor = (language: string) => {
    const serverId = serverFor(language);
    if (!serverId || !tools || !serversWanted() || !folder() || !synced()) return null;
    let session = sessions.get(serverId);
    if (!session) {
      const { label, runsIn } = serverLanguages[serverId];
      const withoutProgram = (why: string) => {
        // Asked again with the next file: the program may have the project open by then.
        sessions.delete(serverId);
        const message = `${why} Open this project in ${runsIn} for help with ${label}, then open the file again.`;
        setServerStates(serverId, { status: "waiting", progress: null, message });
        setLspNote(message);
        return null;
      };
      setServerStates(serverId, { status: "starting", program: undefined, progress: null, message: "" });
      session = readSettings(serverId).then(() => startLsp({
        serverId, workspaceId: ctx.workspace.id, channelId: ctx.channel.id, folder: folder()!,
        override: (codeSetting(`lsp.${serverId}`) as string | undefined) || undefined,
        settings: (section) => settingsOf.get(serverId)?.(section) ?? null,
        onProgress: (progress) => setServerStates(serverId, "progress", progress),
        onMessage: (message) => setServerStates(serverId, "message", message),
        onDiagnostics(uri, list) {
          const key = uriKey(uri);
          diagnostics.set(key, { uri, list });
          setLspProblems(key, problemsOf(uri, list));
          const open = editor?.uri();
          if (open && uriKey(open) === key) editor!.setDiagnostics(open, list);
        },
        onExit(message) {
          if (runsIn) return void withoutProgram(`${runsIn} was closed.`);
          sessions.delete(serverId);
          setServerStates(serverId, { status: "stopped", progress: null, message });
          setLspNote(`${label}: ${message}`);
        },
      })).then((started) => {
        if (!("missing" in started)) {
          // One that colors the file is asked for that at once, and only ready with its first answer: big projects take a while.
          setServerStates(serverId, { status: started.semanticLegend ? "starting" : "ready", program: started.program });
          if (serverId === "c") setLacking(started.library && {
            ...started.library, serverId: "c-library", action: "Add C++ standard library", manual: null, busy: false, failed: false,
          });
          return started;
        }
        if (runsIn) return withoutProgram(`${runsIn} isn't running.`);
        setServerStates(serverId, { status: "missing", message: `Looked for ${started.missing.join(", ")}.` });
        setLspNote(`No ${label} language server was found (${started.missing.join(", ")}). Install one, or set its path in Settings > Plugins > Code.`);
        if (started.install || started.manual) setLspInstall({ serverId, action: "Install it for me", from: started.install, manual: started.manual, busy: false, failed: false });
        return null;
      }, (e) => {
        const message = userMessage(desktopError(e));
        if (runsIn) return withoutProgram(message);
        setServerStates(serverId, { status: "stopped", progress: null, message });
        setLspNote(`${label} language server: ${message}`);
        return null;
      });
      sessions.set(serverId, session);
    }
    return session;
  };
  // Starts a server again, with the open file.
  const reconnect = (serverId: string) => {
    lspClose?.();
    lspClose = undefined;
    void sessions.get(serverId)?.then((session) => session?.stop());
    sessions.delete(serverId);
    if (current) connectServer(current.file, current.live, seq);
  };
  // A server only learns of libraries as it starts.
  const librariesChanged = (serverId: string) => {
    const session = sessions.get(serverId);
    if (current && !source.alone(current.file) && serverFor(languageOf(current.file.name, current.file.language)) === serverId) {
      setLspNote("");
      return reconnect(serverId);
    }
    sessions.delete(serverId);
    void session?.then((started) => started?.stop());
  };
  if (tools) onCleanup(desktop!.code!.libraries.onChange(librariesChanged));
  // The C++ library, while a file is open that misses it.
  const lackingHere = createMemo(() => {
    const library = lacking();
    const file = selected();
    const language = file?.kind === "file" ? languageOf(file.name, file.language) : "";
    return library && (language === "cpp" || (language === "c" && library.c)) ? library : null;
  });
  const lackingNote = () => {
    const library = lackingHere();
    if (!library || library.failed) return lspNote();
    const [names, header] = library.c ? ["C and C++ standard libraries", "<stdio.h>"] : ["C++ standard library", "<iostream>"];
    return library.busy ? `Adding the ${names}, which this computer doesn't have. Headers like ${header} are found once that is done.`
      : `The ${names} can't be found on this computer, so headers like ${header} are missing.`;
  };
  // Whether this view added it, so that one clangd can't use isn't added over and over.
  let libraryAdded = false;
  // Puts the missing server or library in place with `add`, which resolves with false when the person picked no file.
  const addServer = async (add: (serverId: string) => Promise<boolean | void>) => {
    const library = lackingHere();
    const install = library ?? lspInstall();
    if (!install || install.busy) return;
    const show = (change: Partial<ServerInstall> | null) => (library ? setLacking(change && { ...library, ...change }) : setLspInstall(change && { ...install, ...change }));
    show({ busy: true });
    try {
      if ((await add(install.serverId)) === false) {
        show({});
        return;
      }
      if (library) libraryAdded = true;
      show(null);
      setLspNote("");
      // The library's coming starts clangd again in every code view (librariesChanged).
      if (!library) reconnect(install.serverId);
    } catch (e) {
      show({ busy: false, failed: true });
      setLspNote(`Installing ${install.from ?? "the language server"} failed: ${userMessage(desktopError(e))}`);
    }
  };
  const installServer = () => addServer((serverId) => desktop!.code!.installServer(serverId));
  // The library comes by itself; its button is for when that failed, or the person had removed it. clangd starting again
  // tries again.
  createEffect(() => {
    const library = lackingHere();
    if (library && !library.busy && !library.failed && !library.removed && !libraryAdded) untrack(() => void installServer());
  });
  const importServer = () => addServer((serverId) => desktop!.code!.importServer(serverId));
  // Tells clangd how to compile a C++ file whose project doesn't say (clangd.ts), and whether it did.
  const compileAs = async (session: LspSession, file: CodeFile) => {
    if (languageOf(file.name, file.language) !== "cpp") return false;
    const command = await compileCommand(folder()!, segmentsOf(file), diskFiles(ctx.workspace.id, ctx.channel.id), session.target).catch(() => null);
    if (command) session.compileWith(command);
    return !!command;
  };
  // Whether clangd was told so about the open file. It takes a new command at once, but none back: once the project has
  // its own, clangd starts again.
  let compiled = false;
  const recompile = async () => {
    const session = await sessions.get("c");
    if (!session || !current || !lspClose) return;
    const had = compiled;
    compiled = await compileAs(session, current.file);
    if (had && !compiled) reconnect("c");
  };
  // Counts the calls, as only the last one connects: a server can be started again while it is still asked for.
  let connects = 0;
  const connectServer = async (file: CodeFile, live: CodeText, mine: number) => {
    const turn = ++connects;
    const uri = editor?.uri();
    if (!uri || source.alone(file)) return;
    const known = diagnostics.get(uriKey(uri));
    if (known) editor!.setDiagnostics(uri, known.list);
    const language = languageOf(file.name, file.language);
    const serverId = serverFor(language)!;
    const starting = sessionFor(language);
    const answered = () => {
      if (sessions.get(serverId) === starting && serverStates[serverId]?.status === "starting") setServerStates(serverId, "status", "ready");
    };
    await starting?.then(async (session) => {
      const wanted = () => turn === connects && mine === seq && current?.file.id === file.id;
      if (!session || !wanted()) return;
      compiled = await compileAs(session, file);
      if (!wanted()) return;
      session.open(uri, lspLanguage(language), live.ytext.toString());
      let timer: ReturnType<typeof setTimeout> | undefined;
      const flush = () => {
        if (timer === undefined) return;
        clearTimeout(timer);
        timer = undefined;
        session.change(uri, live.ytext.toString());
      };
      const changed = () => {
        clearTimeout(timer);
        timer = setTimeout(flush, 200);
      };
      // The server gets the newest text before every question, or it answers for what was there before the last key.
      attachServer(uri, {
        request: (method, params) => { flush(); return session.request<any>(method, params).finally(answered); }, running: session.running,
        semanticLegend: session.semanticLegend, triggers: session.triggers, signatureTriggers: session.signatureTriggers, fixes: session.fixes,
        command: (command) => { flush(); return session.command(command); },
        async borrow(other, text, ask) {
          const borrowed = await fileAtUri(other);
          if (borrowed) await compileAs(session, borrowed);
          session.open(other, lspLanguage(language), text);
          try { return await ask(); } finally { session.close(other); }
        },
      });
      live.ytext.observe(changed);
      lspClose = () => {
        clearTimeout(timer);
        live.ytext.unobserve(changed);
        attachServer(uri, null);
        session.close(uri);
      };
    });
  };
  // The other files a quick fix, its undo or redo just changed, with their new text.
  const written = new Map<number, string>();
  // Servers check what they only read from disk again once the run folder has it (a header's change in the files that
  // include it, cargo's errors).
  const recheck = (uris: string[]) => {
    if (!tools || !synced() || source.local) return written.clear();
    const texts = new Map(written);
    written.clear();
    void syncFolder(false, texts).then(async () => {
      for (const session of sessions.values()) for (const uri of uris) (await session)?.saved(uri);
    }).catch(fail);
  };
  // Quick fixes that change other files. What they were made for is the run folder's copy, which servers and TypeScript
  // read (on the web, the channel's own).
  // A file's text as the editor would have it: files of this computer open with \n alone (folderSource.ts).
  const asOpened = (text: string) => (source.local ? text.replaceAll("\r\n", "\n") : text);
  const fixTarget: FixTarget = {
    async read(uri) {
      const file = await fileAtUri(uri);
      if (!file) return null;
      const path = segmentsOf(file);
      const text = (await (tools ? diskFiles(ctx.workspace.id, ctx.channel.id) : treeFiles(tree)).load({ list: [], deep: [], read: [path] })).files[path.join("/")] ?? null;
      return text === null ? null : asOpened(text);
    },
    async prepare(title, edits) {
      const fixes = await Promise.all(edits.map(async ({ uri, edits: changes, base }: FileEdits): Promise<FileFix> => {
        const file = await fileAtUri(uri);
        const text = base === undefined ? await fixTarget.read(uri) : asOpened(base);
        if (!file || text === null) throw new Error(`${decodeURIComponent(uri.split("/").pop() ?? "")} isn't a file of this ${source.local ? "folder" : "channel"}, so the fix can't change it.`);
        return { file, edits: changes, base: text };
      }));
      const write = await source.prepareFix(fixes);
      return async () => {
        await write();
        // Left unsaved here, so they show in tabs.
        if (disk) setTabs([...new Set([...open(), ...fixes.map((fix) => fix.file.id)])]);
        for (const fix of fixes) written.set(fix.file.id, fixedText(fix));
        const exchange = async (back: boolean) => {
          for (const fix of fixes) {
            const [from, to] = back ? [fixedText(fix), fix.base] : [fix.base, fixedText(fix)];
            written.set(fix.file.id, await source.exchangeText(fileOf(fix.file.id) ?? fix.file, from, to));
          }
          recheck(edits.map(({ uri }) => uri));
        };
        ctx.history.push({ label: title, icon: "quick-fix", undo: () => exchange(true), redo: () => exchange(false) });
        const shown = fixes.find((fix) => addedAt(fix).body) ?? fixes[0];
        const added = positionAt(fixedText(shown), addedAt(shown).at);
        showToast(`Changed ${fixes.map(({ file }) => file.name).join(" and ")}.`, { ms: 8000, action: { label: "Open", run: () => openAt(shown.file, added.line + 1, added.character + 1) } });
      };
    },
    done: (files) => recheck(files.map(({ uri }) => uri)),
    failed: setError,
  };
  const stopServers = () => {
    for (const session of sessions.values()) void session.then((s) => s?.stop());
    sessions.clear();
    setServerStates(reconcile({}));
  };
  // Language features: on in this channel unless turned off here, and stopped while nobody codes in it, or in any
  // channel for the page's own (activity.ts). Servers also follow "Use language servers"; TypeScript, JSON and CSS
  // checks run in the page.
  const featuresEnabled = () => featuresOn(place);
  const serversWanted = () => featuresEnabled() && codeSetting("lsp") !== false && !channelIdle(place);
  onMount(coded);
  createEffect(on(() => ctx.active(), (shown) => shown && coded(), { defer: true }));
  onCleanup(() => forgetChannel(place));
  createEffect(() => setTypeScriptPaused(codingIdle()));
  createEffect(() => setBuiltInChecks(featuresEnabled() && !codingIdle()));
  createEffect(() => setProjectOff(fileUri(projectRoot()), !featuresEnabled() || channelIdle(place)));
  createEffect(on(() => codeSetting("idle"), idleTimeChanged, { defer: true }));
  // A change applies to the open file at once; what servers said about other files goes when they are turned off.
  createEffect(on(serversWanted, (wanted) => {
    lspClose?.();
    lspClose = undefined;
    if (!wanted) {
      stopServers();
      setLspInstall(null);
      setLacking(null);
      if (channelIdle(place)) return;
      setLspNote("");
      diagnostics.clear();
      setLspProblems(reconcile({}));
    } else if (current) connectServer(current.file, current.live, seq);
  }, { defer: true }));
  const restartFeatures = () => {
    coded();
    lspClose?.();
    lspClose = undefined;
    stopServers();
    setLspNote("");
    reloadProject(fileUri(projectRoot()));
    if (current) connectServer(current.file, current.live, seq);
  };
  // The run folder changes as the channel syncs, packages install or builds run: TypeScript and the servers hear of
  // it. What TypeScript read before the first sync of this session is read again.
  createEffect(on(synced, (ready) => {
    const at = folder();
    if (!ready || !at || !tools) return;
    const root = fileUri(at);
    reloadProject(root);
    let stop: (() => void) | undefined;
    let closed = false;
    void desktop!.code!.watch(ctx.workspace.id, ctx.channel.id, (changes) => {
      if (disk) void disk.diskChanged(changes).catch(fail);
      projectFilesChanged(root, changes.map((change) => change.path));
      if (changes.some((change) => changesCompileCommand(change.path))) void recompile();
      for (const [serverId, session] of sessions) {
        void session.then(async (started) => {
          if (!started) return;
          started.filesChanged(changes);
          if (!changes.some((change) => changesSettings(serverId, change.path))) return;
          await readSettings(serverId);
          started.settingsChanged();
        });
      }
    }).then((unwatch) => (closed ? unwatch() : (stop = unwatch)), () => {});
    onCleanup(() => {
      closed = true;
      stop?.();
    });
  }));
  onCleanup(() => {
    clearTimeout(syncTimer);
    stopServers();
  });
  // Files opened alone and folders past the watch's limit aren't watched: they are looked at when the person comes back.
  if (disk) {
    const lookAgain = () => {
      if (ctx.active()) void (openFolder?.gone ? opening!.changed() : disk.diskChanged()).catch(fail);
    };
    // A folder that is gone is a view of its own, until it is back.
    createEffect(() => { if (tree.error && openFolder && !openFolder.gone) void opening!.changed().catch(fail); });
    window.addEventListener("focus", lookAgain);
    onCleanup(() => window.removeEventListener("focus", lookAgain));
    createEffect(on(() => ctx.active(), (shown) => shown && lookAgain(), { defer: true }));
    createEffect(() => disk.setAlone(opening!.opened().files));
  }
  // Development runs answer scripts/code-compare's questions about the open file (probe.ts).
  if (devBuild) {
    let hide: (() => void) | undefined;
    let closed = false;
    void import("./probe").then(({ exposeProbe }) => {
      if (closed) return;
      hide = exposeProbe(ctx.channel.id, {
        state: () => ({
          folder: folder(), synced: synced(), path: current ? pathOf(current.file) : null, uri: editor?.uri() ?? null,
          loading: loading(), note: lspNote(), status: languageState()?.status ?? null, root: projectRoot(),
        }),
        setFeatures: (on) => setFeaturesOn(place, on),
        async open(path) {
          const file = await entryAt(path.split("/"));
          if (file?.kind !== "file") return false;
          select(file.id);
          return true;
        },
      });
    });
    onCleanup(() => {
      closed = true;
      hide?.();
    });
  }

  // Problems: the open file's from every source, and what language servers said about the others.
  const openAt = (file: CodeFile, line: number, column: number) => {
    if (active() === file.id && current) return editor?.revealLine(line, column);
    revealLine = { id: file.id, line, column };
    select(file.id);
  };
  const fixAt = (file: CodeFile, line: number, column: number) => {
    const shown = active() === file.id && current?.file.id === file.id;
    fixing = shown ? null : file.id;
    openAt(file, line, column);
    if (shown) editor?.quickFix();
  };
  // Problems in an open folder can be in folders nobody opened yet: loaded, so the list leads to the files.
  createEffect(() => {
    if (disk) for (const [key, problems] of Object.entries(lspProblems)) if (problems?.length && !fileAtKey(key)) void fileAtUri(key).catch(fail);
  });
  const problemGroups = createMemo(() => {
    const groups: { file: CodeFile | undefined; path: string; problems: Problem[] }[] = [];
    const open = selected();
    if (open && ownProblems().length) groups.push({ file: open, path: pathOf(open), problems: ownProblems() });
    for (const [key, problems] of Object.entries(lspProblems)) {
      if (!problems?.length) continue;
      const file = fileAtKey(key);
      const same = groups.find((group) => group.file && group.file === file);
      if (same) same.problems = [...same.problems, ...problems];
      else groups.push({ file, path: file ? pathOf(file) : decodeURIComponent(key.split("/").pop() ?? key), problems });
    }
    return groups;
  });
  // The open file's language features, for the status bar.
  const builtIn: Record<string, string> = { typescript: "TypeScript", javascript: "TypeScript", json: "JSON", css: "CSS", html: "HTML" };
  const languageState = createMemo((): LanguageState | null => {
    const file = selected();
    if (file?.kind !== "file" || unsupported()) return null;
    const language = languageOf(file.name, file.language);
    const serverId = serverFor(language);
    if (!builtIn[language] && !serverId) return null;
    const label = builtIn[language] ? `${builtIn[language]} (built in)` : `${serverLanguages[serverId!].label} language server`;
    if (!featuresEnabled()) return { label, status: "off" };
    if (channelIdle(place) || codingIdle()) return { label, status: "paused" };
    if (builtIn[language]) return { label, status: "ready" };
    if (source.alone(file)) return { label, status: "unavailable", message: "Language servers need the file's folder: open the folder instead." };
    if (!tools) return { label, status: "unavailable" };
    if (codeSetting("lsp") === false) return { label, status: "off", message: "Language servers are turned off in Settings > Plugins > Code." };
    const server = serverStates[serverId!];
    if (!server) return { label, status: "starting", message: lspNote() };
    const status = server.progress ? "indexing" : server.status;
    if (status === "ready" && lackingHere()) return { label, program: server.program, status, lacks: lackingHere()!.busy ? "Adding C++ library" : "No C++ library", message: lackingNote() };
    return { label, program: server.program, status, progress: server.progress, message: server.message || lspNote() };
  });
  const librariesHere = createMemo(() => {
    const file = selected();
    const serverId = file?.kind === "file" && tools ? serverFor(languageOf(file.name, file.language)) : undefined;
    return serverId && serverLanguages[serverId].libraries ? { serverId, label: serverLanguages[serverId].label } : null;
  }, null, { equals: (a, b) => a?.serverId === b?.serverId });
  const count = (severity: Problem["severity"]) => problemGroups().reduce((sum, group) => sum + group.problems.filter((p) => p.severity === severity).length, 0);
  const problemsOpen = () => ctx.isSidePanelOpen("problems");
  const toggleProblems = () => ctx.toggleSidePanel("problems", "Problems", solidMount(() => (
    <ProblemsPanel problems={problemGroups} onOpen={openAt} onFix={canEdit() ? fixAt : undefined} note={lackingNote}
      install={() => lackingHere() ?? lspInstall()} onInstall={() => void installServer()} onImport={() => void importServer()} />
  )));
  // Go to definition: a file of the channel opens in its tab; one outside it (an installed package in the run folder,
  // a TypeScript library) shows read only over the editor.
  const [outside, setOutside] = createSignal<OutsideTarget | null>(null);
  const outsideTarget = (uri: string, line: number, column: number): OutsideTarget | null => {
    const name = decodeURIComponent(uri.split("/").pop() ?? "");
    if (canonical(uri).startsWith(`${libRoot}/`)) return { uri, label: `TypeScript: ${name}`, name, line, column, read: () => libraryText(uri) };
    const disk = folder();
    const prefix = disk ? `${uriKey(fileUri(disk))}/` : "";
    if (!disk || !uriKey(uri).startsWith(prefix)) return null;
    // uriKey only lower-cases what it decodes, so the same characters spell the path as it is.
    const path = decodeURIComponent(uri.replace(/^file:\/+/, "")).replaceAll("\\", "/").slice(prefix.length).split("/");
    const read = async () => (await desktop!.code!.load(ctx.workspace.id, ctx.channel.id, { list: [], deep: [], read: [path] })).files[path.join("/")] ?? null;
    return { uri, label: path.join("/"), name, line, column, read };
  };
  const openFile = (uri: string, line: number, column: number) => {
    const file = fileAtKey(uriKey(uri));
    if (file) {
      setOutside(null);
      openAt(file, line, column);
      return true;
    }
    const target = outsideTarget(uri, line, column);
    setOutside(target);
    return !!target;
  };
  createEffect(on(active, () => setOutside(null), { defer: true }));

  // AI suggestions, when turned on in the status bar or the plugin's settings.
  const isAuto = createMemo(() => docsChoice(place).mode === "auto");
  const docs = createLinkedDocs(ctx, place, () => suggestionsOn() && !docsChoice(place).paused && !isAuto());
  const auto = createAutoDocs({
    workspaceId: ctx.workspace.id, place, references: ctx.references, linked: docs.linkedIds, files: () => (tools ? diskFiles(ctx.workspace.id, ctx.channel.id) : treeFiles(tree)),
    enabled: createMemo(() => ctx.active() && suggestionsOn() && !docsChoice(place).paused && isAuto()),
    busy: () => ["asking", "loading"].includes(suggestions.state().status) || ahead.state() === "reading",
  });
  const givenDocs = () => ({ passages: isAuto() ? auto.sent().map(({ passage }) => passage) : docs.given(), limit: docsChoice(place).limit, found: isAuto() });
  const suggestions = createSuggestions(ctx.workspace.id, givenDocs, (reply) => ahead.answered(reply));
  // A file that is only looked at isn't sent anywhere: it goes along with the docs once a suggestion was asked for in it.
  let askedIn: number | undefined;
  const openCode = (file: CodeFile, around: CodeAround): OpenCode => ({ name: file.name, path: source.alone(file) ? null : segmentsOf(file), ...around });
  createEffect(() => {
    if (!ctx.active()) return;
    const left = new AbortController();
    onCleanup(() => left.abort());
    onCleanup(fileOpener.give(openFile));
    onCleanup(inlineSource.give(async (name, around, signal) => {
      if (!suggestionsOn()) return "";
      const file = selected();
      askedIn = file?.id;
      if (file) await auto.asked(openCode(file, around));
      if (signal.aborted) return "";
      return suggestions.ask({ file: file?.name ?? name, ...around }, AbortSignal.any([signal, left.signal]));
    }));
  });
  // Where the caret rests, a suggestion is likely asked for next: its docs are picked and read ahead.
  createEffect(on([position, active], () => {
    const resting = setTimeout(() => {
      const file = selected(), around = editor?.around();
      if (file && file.id === askedIn && around) auto.rests(openCode(file, around));
    }, caretRestMs);
    onCleanup(() => clearTimeout(resting));
  }, { defer: true }));
  const readDocs = createMemo(() => (ctx.active() && canEdit() ? docsKey(ctx.workspace.id, givenDocs()) : null), null, { equals: sameDocs });
  const ahead = createReadAhead(readDocs, (options) => {
    const file = selected(), around = editor?.around();
    return suggestions.readAhead(file && file.id === askedIn && around ? { file: file.name, ...around } : null, options);
  });
  // Before Monaco and the terminals, which keep keys to themselves.
  onMount(() => ["keydown", "pointerdown"].forEach((type) => viewBox.addEventListener(type, ahead.note, true)));
  createEffect(() => editorReady() && editor?.setInline(suggestionsOn()));
  const models = createSuggestionModels(ctx.workspace.id, () => ctx.active(), () => suggestions.state().status);
  createEffect(on(() => suggestionChoice(ctx.workspace.id), () => suggestions.reset(), { defer: true }));
  // What went wrong is told once until a request works again, not at every pause; the status bar keeps showing it.
  let told = "";
  createEffect(on(suggestions.state, (state) => {
    if (state.status === "ready" || state.status === "none") told = "";
    if (state.status !== "failed" || state.message === told) return;
    told = state.message;
    setError(`AI suggestion: ${told}`);
  }));
  const canSuggest = () => suggestionsOn() && canEdit() && !readOnly() && selected()?.kind === "file" && !unsupported() && !media();

  // Run: this file with its language's usual command, or one of the channel's run configurations, in a terminal.
  const shell = () => (codeSetting("terminal.shell") as string | undefined) || undefined;
  const hasRoot = (name: string) => tree.children(null).some((file) => file.name.toLowerCase() === name.toLowerCase());
  const fileRun = () => {
    const file = selected();
    if (file?.kind !== "file") return null;
    const command = fileCommand(languageOf(file.name, file.language), source.alone(file)?.path ?? segmentsOf(file).join("/"), hasRoot);
    return command ? { file, command } : null;
  };
  // Runs work on the channel's files as they are now, so only shells start in the project.
  const startRun = (title: string, command: string | null, project?: string) => run(async () => {
    await syncFolder(true);
    const waiting = command ? disk?.dirtyIds() ?? [] : [];
    if (waiting.length) showToast(`This runs the saved files. ${waiting.length === 1 ? `${fileOf(waiting[0])?.name ?? "One file"} has` : `${waiting.length} files have`} unsaved changes.`);
    await openTerminal(place, { workspaceId: ctx.workspace.id, channelId: ctx.channel.id, shell: shell(), project }, title, command);
  });
  const runFile = () => {
    const found = fileRun();
    rememberRun(place, "file");
    if (!found) return setError("There is no usual command for this file. Add a run configuration instead.");
    void startRun(found.file.name, found.command);
  };
  const runConfig = (config: RunConfig) => {
    rememberRun(place, config.id);
    if (!isApproved(place, config, ctx.users.me())) return setConfirming(config);
    void startRun(config.name, config.command);
  };
  const runDefault = () => {
    const last = lastRun(place);
    const config = typeof last === "number" ? runs.value.find((r) => r.id === last) : undefined;
    if (config) runConfig(config);
    else runFile();
  };
  const newTerminal = () => void startRun("Terminal", null, projectOf(place));
  const toggleTerminal = () => {
    if (!terminals[place]?.length) return newTerminal();
    const typing = !!document.activeElement?.closest(".code-terminal");
    showPanel(place, !panelShown(place));
    if (typing) focusText();
  };
  const runsOpen = () => ctx.isSidePanelOpen("runs");
  const toggleRuns = () => ctx.toggleSidePanel("runs", "Run configurations", solidMount(() => (
    <RunPanel runs={() => runs.value} canEdit={() => ctx.can("edit_content")} who={(id) => ctx.users.get(id).displayName}
      approved={(config) => isApproved(place, config, ctx.users.me())}
      onAdd={async (name, command) => {
        const { id } = await api.call<{ id: number }>("add-run", { channel_id: ctx.channel.id, name, command });
        approve(place, id, command);
      }}
      onSave={async (config, name, command) => {
        await api.call("update-run", { run_id: config.id, name, command });
        approve(place, config.id, command);
      }}
      onRemove={async (config) => void (await api.call("remove-run", { run_id: config.id }))}
      onRun={runConfig} />
  )));
  const runMenu = (event: MouseEvent) => {
    const found = fileRun();
    ctx.openContextMenu(event, [
      ...(found ? [{ label: `Run ${found.file.name}`, icon: "play", action: runFile }] : []),
      ...runs.value.map((config) => ({ label: config.name, icon: "play", action: () => runConfig(config) })),
      ...(found || runs.value.length ? ["separator" as const] : []),
      { label: "New terminal", icon: "terminal", action: newTerminal },
      ...(projectOf(place) && !openFolder ? [{ label: "New terminal in the run folder", icon: "terminal", action: () => void startRun("Terminal", null) }] : []),
      { label: "Run configurations", icon: "settings", action: () => !runsOpen() && toggleRuns() },
      { label: openFolder ? "Show the folder in the file manager" : "Open the run folder", icon: "folder", action: () => void desktop!.code!.openFolder(ctx.workspace.id, ctx.channel.id).catch(fail) },
    ] as MenuEntry[]);
  };

  // Other members' carets and selections in the open file.
  createEffect(() => {
    tick();
    const live = current;
    const others = ctx.presence.others();
    if (!editor || !live || source.local) return;
    const index = (value: unknown) => {
      try {
        const rel = Y.decodeRelativePosition(fromBase64(String(value)));
        return Y.createAbsolutePositionFromRelativePosition(rel, live.live.doc)?.index ?? null;
      } catch { return null; }
    };
    editor.setRemote(others.flatMap((other) => {
      const state = other.state as { file?: number; a?: unknown; h?: unknown } | null;
      if (state?.file !== live.file.id) return [];
      const anchor = index(state.a), head = index(state.h);
      if (anchor === null || head === null) return [];
      const who = ctx.users.get(other.userId);
      return [{ id: other.userId, name: who.displayName, color: who.color, anchor, head }];
    }));
  });
  const viewers = createMemo(() => {
    const map = new Map<number, number[]>();
    if (source.local) return map;
    for (const other of ctx.presence.others()) {
      const file = (other.state as { file?: number } | null)?.file;
      if (typeof file === "number") (map.get(file) ?? map.set(file, []).get(file)!).push(other.userId);
    }
    return map;
  });

  // TypeScript reads the project from the run folder on desktop, else from the channel's files (typescript/client.ts).
  if (tools && !source.local) onMount(() => void desktop!.code!.folder(ctx.workspace.id, ctx.channel.id).then((path) => folder() ?? setFolder(path), () => {}));
  createEffect(() => {
    if (!editorReady()) return;
    const disk = folder();
    if (tools && disk === null) return;
    const root = fileUri(disk ?? ownRoot);
    const off = untrack(() => !featuresOn(place));
    if (disk) {
      onCleanup(addProject(root, diskFiles(ctx.workspace.id, ctx.channel.id), off));
      return;
    }
    const files = treeFiles(tree);
    onCleanup(addProject(root, files, off));
    createEffect(on(tree.changes, () => {
      const changed = files.changed();
      if (changed.length) projectFilesChanged(root, changed);
    }, { defer: true }));
  });

  onMount(() => {
    void createEditor(host).then((value) => {
      if (left) return value.dispose();
      editor = value;
      editor.onProblems(() => setOwnProblems(editor!.ownProblems()));
      setEditorReady(true);
      const file = selected();
      if (file?.kind === "file") void openText(file);
    }, fail);
  });
  createEffect(on(active, (id) => {
    const file = id === null ? undefined : fileOf(id);
    if (!editor) return;
    if (file?.kind === "file") void openText(file);
    else void closeText();
  }, { defer: true }));
  // A file's name says its type and its address, so an open shared file opens again when anyone renames it.
  createEffect(on(() => ({ id: active(), name: selected()?.name }), ({ id, name }, before) => {
    if (source.local || !editor || id === null || openingId !== id || before?.id !== id || !name || !before.name || before.name === name) return;
    const at = host.contains(document.activeElement) ? editor.selection() : null;
    if (at) reveal = { id, offset: Math.min(at.anchor, at.head), length: Math.abs(at.head - at.anchor) };
    void openText(selected()!);
  }));
  // The remembered tab's file is loaded after the editor on a first open.
  createEffect(on(() => selected()?.kind === "file", (isFile) => {
    const file = selected();
    if (isFile && editor && !current && file && openingId !== file.id) void openText(file);
  }));
  onCleanup(() => {
    // What is still loading must not reach the editor any more.
    left = true;
    seq++;
    ctx.presence.set(null);
    void closeText().finally(() => editor?.dispose());
    for (const text of kept.values()) void text.close().catch(fail);
    kept.clear();
  });

  // A followed link opens its file.
  createEffect(() => {
    const target = ctx.target();
    if (target?.kind !== "file") return;
    if (source.local) return void setError("That link is to one of the channel's shared files. Close what you have open here to see them.");
    const id = Number(target.id);
    void tree.reveal([id]).then((found) => {
      if (found.has(id) && fileOf(id)?.kind === "file") select(id);
      else setError("That file is no longer here.");
    }, fail);
  });

  const openHit = (hit: Hit) => {
    if (active() === hit.file.id && current) return editor?.reveal(hit.offset, hit.length);
    reveal = { id: hit.file.id, offset: hit.offset, length: hit.length };
    void run(async () => {
      await tree.reveal([hit.file.id]);
      select(hit.file.id);
    });
  };
  const findOpen = () => ctx.isSidePanelOpen("find");
  const openTextOf = (id: number) => (current?.file.id === id ? current.live.ytext.toString() : null);
  // Desktop searches the run folder in the main process; the web app searches the content store in the page.
  const searchFiles = async (query: string, show: (found: Found) => void, cancelled: () => boolean): Promise<Found | null> => {
    if (tools) {
      const { missing } = await syncFolder(true);
      if (cancelled()) return null;
      const hits = await desktop!.code!.search(ctx.workspace.id, ctx.channel.id, query);
      if (!hits || cancelled()) return null;
      const open = current && !source.alone(current.file) ? { file: current.file, path: segmentsOf(current.file), text: current.live.ytext.toString() } : null;
      return { hits: folderHits(hits, disk ? disk.fileAt : (path) => entryIn(path, runName), open, query), missing };
    }
    await tree.hydrate(true);
    if (cancelled()) return null;
    return searchStore(tree.all(), query, openTextOf, show, cancelled);
  };
  // Files' paths for search by name, worked out again only after entries changed.
  let names: { changes: number; entries: NameEntry[] } | undefined;
  const nameEntries = () => {
    const changes = untrack(tree.changes);
    if (!names || names.changes !== changes) names = { changes, entries: nameIndex(tree.all()) };
    return names.entries;
  };
  // Names in the folders loaded so far at once, then in the whole project once the rest has loaded.
  const searchNames = async (query: string, show: (found: NamesFound) => void, cancelled: () => boolean): Promise<NamesFound | null> => {
    if (disk) {
      const entries = (await disk.allFiles()).map((file): NameEntry => {
        const path = pathOf(file);
        return { file, path, lower: path.toLowerCase(), nameAt: path.length - file.name.length };
      });
      return cancelled() ? null : findNames(entries, query);
    }
    const first = findNames(nameEntries(), query);
    if (tree.complete) return first;
    show(first);
    await tree.hydrate(true);
    return cancelled() ? null : findNames(nameEntries(), query);
  };
  // A file found by name opens and shows in the explorer: its folders open and its row scrolls into view.
  const openFound = (file: CodeFile) => void run(async () => {
    await tree.reveal([file.id]);
    for (const folder of ancestors(file.id)) expand(folder);
    select(file.id);
    const row = rows().find((r) => r.id === file.id);
    if (row) shownRows.reveal(row);
    requestAnimationFrame(() => treeBox?.querySelector(".code-tree-item.selected")?.scrollIntoView({ block: "nearest" }));
  });
  const toggleFind = () => ctx.toggleSidePanel("find", "Search", solidMount(() => (
    <FindPanel mode={findMode()} onMode={setFindMode} search={searchFiles} searchNames={searchNames} pathOf={pathOf}
      onOpen={openHit} onOpenFile={openFound} onKeys={findKeys} onError={fail} />
  )));
  // A mode's shortcut opens the panel in it, switches to it when the panel shows the other, and closes the panel
  // from its own mode. The panel is outside the view, so it hands these keys over too.
  const findBy = (mode: FindMode) => {
    if (findOpen() && findMode() !== mode) return setFindMode(mode);
    setFindMode(mode);
    toggleFind();
  };
  const findKeys = (event: KeyboardEvent) => {
    const mode = codeKeymap.is(event, "find") ? "contents" : codeKeymap.is(event, "find-file") ? "names" : null;
    if (!mode) return false;
    event.preventDefault();
    findBy(mode);
    return true;
  };
  const undoKeys = historyKeys(ctx.history, fail);
  // Ahead of the editor and the file list, which have uses of their own for Ctrl+Left and Right. A terminal gets its keys.
  const tabKeys = (event: KeyboardEvent) => {
    if ((event.target as HTMLElement).closest(".code-terminal")) return;
    const action = codeKeymap.find(event);
    const steps = action === "next-file" || action === "previous-file";
    // Held for an arrow key, Ctrl+Space would show and hide the details of the editor's completion list all the while.
    const repeated = event.repeat && event.code === "Space" && event.ctrlKey;
    if (!steps && !repeated) return;
    event.preventDefault();
    event.stopPropagation();
    if (steps) actions[action]();
  };
  onMount(() => viewBox.addEventListener("keydown", tabKeys, true));
  const showList = () => {
    panes.reveal("explorer");
    if (active() !== null && focusRow(active()!)) return;
    if (rows().length) focusTree(treeBox);
    else treeBox?.focus();
  };
  const actions: Record<string, () => void> = {
    save: () => { if (current) void saveFile(current.file.id); },
    files: showList,
    "next-file": () => stepFile(1),
    "previous-file": () => stepFile(-1),
    "close-file": closeShown,
    problems: toggleProblems,
    ...(tools ? { terminal: toggleTerminal } : {}),
  };
  const keys = (event: KeyboardEvent) => {
    if (findKeys(event)) return;
    const action = codeKeymap.find(event);
    const act = action === "suggest" && canSuggest() ? () => editor?.suggestNow() : actions[action ?? ""];
    if (act) {
      event.preventDefault();
      return act();
    }
    if (renameKeymap.is(event, "rename")) {
      const target = event.target as HTMLElement;
      if (target.closest(".monaco-editor, input, textarea") || !selected() || !canRename(selected()!.id)) return;
      event.preventDefault();
      setRenaming(selected()!.id);
    } else undoKeys(event);
  };

  const dropAt = (event: DragEvent, file: CodeFile | null) => {
    if (dragged === null) {
      if (source.local || !hasCodeFile(event.dataTransfer) || !canEdit()) return;
      event.preventDefault();
      event.stopPropagation();
      return setDrop({ id: file === null ? null : file.kind === "folder" ? file.id : file.parentId, inside: file?.kind === "folder" });
    }
    const target = file === null ? null : file.kind === "folder" ? file.id : file.parentId;
    if (target === dragged || (target !== null && ancestors(target).includes(dragged))) return setDrop(null);
    event.preventDefault();
    event.stopPropagation();
    setDrop({ id: target, inside: file?.kind === "folder" });
  };
  let dragged: number | null = null;

  const toggleFolder = (id: number) => setFolderOpen(id, !expanded[id]);
  // A click on a row, or Enter on it: a file opens, a folder folds.
  const press = (file: CodeFile) => (file.kind === "file" ? select(file.id) : toggleFolder(file.id));
  const canRename = (id: number) => canEdit() && !source.alone(fileOf(id)!);
  const treeStop = createTreeStop(() => rows().filter((row) => !row.loading).map((row) => row.id), active);
  keepRowFocused(rows, () => treeBox);
  // Gives the keyboard to an entry's row; false when it isn't shown.
  const focusRow = (id: number) => {
    const row = rows().find((each) => each.id === id && !each.loading);
    if (!row) return false;
    shownRows.reveal(row);
    treeStop.focused(id);
    focusTree(treeBox);
    return true;
  };
  const closeFolders = (from: number | null) => {
    const top = from === null ? null : ancestors(from).at(-1) ?? from;
    setExpanded(reconcile({}));
    rememberFolders();
    if (top !== null) focusRow(top);
  };
  // The row whose entry is about to be deleted.
  const [deleting, setDeleting] = createSignal<{ id: number; row: HTMLElement } | null>(null);
  const toDelete = () => (deleting() ? fileOf(deleting()!.id) : undefined);
  // The list's own keys, on an entry's row or on the list itself (null). True for a key that did something.
  const listKeys = (event: KeyboardEvent & { currentTarget: HTMLElement }, file: CodeFile | null): boolean => {
    if (event.target !== event.currentTarget) return false;
    const editable = canEdit() && canHold && !(file && source.alone(file));
    const row = event.currentTarget;
    const doing: Record<string, (() => unknown) | false | null> = {
      delete: file && editable && (() => setDeleting({ id: file.id, row })),
      cut: file && editable && (() => hold(file, true)),
      copy: file && editable && (() => hold(file, false)),
      paste: editable && !!held() && (() => paste(file)),
      "cancel-cut": !!held()?.cut && (() => setHeld(null)),
      "copy-path": file && (() => copyPath(file)),
      collapse: () => closeFolders(file?.id ?? null),
    };
    const act = doing[deleteKeymap.is(event, "delete") ? "delete" : filesKeymap.find(event) ?? ""];
    if (!act) return false;
    event.preventDefault();
    event.stopPropagation();
    act();
    return true;
  };

  const RenameField = (props: { id: number }) => {
    // A row shows another file once the list changes; the field stays with the one it was opened for.
    const id = props.id;
    const before = fileOf(id)?.name ?? "";
    let done = false;
    // A name left as it was renames nothing, also when someone else gave it another one meanwhile.
    const finish = (name: string, toEditor = false) => {
      if (done) return;
      done = true;
      if (renaming() === id) setRenaming(null);
      void nameEntry(id, name === before ? "" : name.trim(), toEditor);
    };
    return <input class="code-rename" aria-label="Name" value={before} ref={(el) => queueMicrotask(() => { el.focus(); el.select(); })}
      onClick={(event) => event.stopPropagation()}
      onDblClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.stopPropagation()}
      onBlur={(event) => finish(event.currentTarget.value)}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key !== "Enter" && event.key !== "Escape") return;
        // Back to the row once the field is gone, so the keys go on in the tree.
        const treeItem = treeRowOf(event.currentTarget);
        if (event.key === "Enter") finish(event.currentTarget.value, true);
        else finish(before);
        treeItem?.focus();
      }} />;
  };

  // Enter goes on to the file's text, Space only shows it.
  const rowKeys = ({ id }: TreeRow, file: CodeFile) => treeKeys({
    activate: (event) => (event.key === "Enter" && file.kind === "file" ? goTo(id) : press(file)),
    toggle: () => toggleFolder(id), rename: () => canRename(id) && setRenaming(id), jumps: true,
  });
  const Row = (row: TreeRow) => {
    const file = () => fileOf(row.id)!;
    return (
      <Show when={!row.loading} fallback={
        <div class="code-tree-item code-tree-loading" style={{ "--depth": row.depth }} aria-hidden="true">
          <span class="code-tree-spacer" /><Skeleton kind="line" />
        </div>
      }>
      <Show when={fileOf(row.id)}>
        <div classList={{ "code-tree-item": true, selected: active() === row.id, cut: isCut(row.id), "drop-inside": drop()?.inside === true && drop()?.id === row.id, "drop-sibling": drop()?.inside === false && drop()?.id === file().parentId && file().kind === "file" }}
          role="treeitem" aria-level={row.depth + 1} aria-selected={active() === row.id} title={source.alone(file())?.shown}
          aria-expanded={file().kind === "folder" ? !!expanded[row.id] : undefined}
          tabIndex={treeStop.tabIndex(row.id)} ref={treeRow} onFocus={() => treeStop.focused(row.id)}
          onKeyDown={(event) => listKeys(event, file()) || rowKeys(row, file())(event)}
          style={{ "--depth": row.depth }} draggable={canEdit() && !source.alone(file()) && renaming() !== row.id}
          onClick={() => press(file())}
          onDblClick={() => canRename(row.id) && setRenaming(row.id)}
          onContextMenu={(event) => menu(event, file())}
          onDragStart={(event) => { dragged = row.id; event.dataTransfer!.effectAllowed = "move"; event.dataTransfer!.setData("application/x-makework-code", String(row.id));
            if (file().kind === "file" && !source.local) event.dataTransfer!.setData(codeFileType, JSON.stringify({ workspaceId: ctx.workspace.id, channelId: ctx.channel.id, id: row.id })); }}
          onDragEnd={() => { dragged = null; setDrop(null); }}
          onDragOver={(event) => dropAt(event, file())}
          onDrop={(event) => {
            const at = drop();
            setDrop(null);
            if (!at) return;
            event.preventDefault();
            event.stopPropagation();
            if (dragged !== null) void move(dragged, at.id);
            else takeFrom(event, at.id);
          }}>
          <Show when={file().kind === "folder"} fallback={<span class="code-tree-spacer" />}>
            <span classList={{ "code-chevron": true, open: !!expanded[row.id] }}><Icon name="collapsed" size={12} /></span>
          </Show>
          <Icon name={file().kind === "folder" ? "code-folder" : "code-file"} size={14} />
          <Show when={renaming() === row.id} fallback={<span class="code-tree-name">{file().name}</span>}>
            <RenameField id={row.id} />
          </Show>
          <span class="code-viewers"><For each={(viewers().get(row.id) ?? []).slice(0, 3)}>{(id) => <Avatar user={ctx.users.get(id)} size={16} />}</For></span>
        </div>
      </Show>
      </Show>
    );
  };

  return <div ref={viewBox} class="code-view" role="presentation" tabIndex={-1} onKeyDown={keys} {...fileDrop.on}>
    <aside class="code-explorer" classList={panes.classes("explorer", "left")} style={{ width: treeWidth() === null ? undefined : `${treeWidth()}px` }}>
      <div class="code-explorer-head">
        <span title={openFolder ? `${openFolder.shown}, open on this computer only` : undefined}>{openFolder?.name ?? (source.local ? "Open files" : "Explorer")}</span>
        <Show when={canHold}>
          <button class="icon-button" title="New file" aria-label="New file" disabled={!canEdit()} onClick={() => void add("file", null)}><Icon name="add" /></button>
          <button class="icon-button" title="New folder" aria-label="New folder" disabled={!canEdit()} onClick={() => void add("folder", null)}><Icon name="folder-add" /></button>
        </Show>
        <Show when={opening} fallback={
          <button class="icon-button" title="Import files or a folder" aria-label="Import" disabled={!canEdit() || importing() !== null} onClick={(event) => ctx.openContextMenu(event, [
            { label: "Import files...", icon: "upload", action: () => pickImport(null, false) },
            { label: "Import a folder...", icon: "folder-upload", action: () => pickImport(null, true) },
          ] as MenuEntry[])}><Icon name="upload" /></button>
        }>
          <button class="icon-button" title="Open a folder or file of this computer" aria-label="Open" onClick={openMenu}><Icon name="folder" /></button>
        </Show>
        <Show when={aiOn("text")}>
          <button class="icon-button" classList={{ on: docs.open() }} title="Docs for the AI" aria-label="Docs for the AI" aria-pressed={docs.open()} onClick={docs.toggle}><Icon name="channel-docs" /></button>
        </Show>
        <Show when={!source.local || openFolder}>
          <button class="icon-button" classList={{ on: findOpen() }} aria-label="Search"
            title={`Search: in files (${chordLabel(codeKeymap.keysOf("find")[0] ?? "")}), by name (${chordLabel(codeKeymap.keysOf("find-file")[0] ?? "")})`}
            onClick={toggleFind}><Icon name="search" /></button>
        </Show>
      </div>
      <input ref={filePicker} type="file" multiple hidden onChange={(event) => { const picked = [...(event.currentTarget.files ?? [])]; event.currentTarget.value = ""; if (picked.length) void runImport(fromPicked(picked), importParent); }} />
      <input ref={folderPicker} type="file" hidden {...{ webkitdirectory: "" }} onChange={(event) => { const picked = [...(event.currentTarget.files ?? [])]; event.currentTarget.value = ""; if (picked.length) void runImport(fromPicked(picked), importParent); }} />
      <div ref={treeBox} classList={{ "code-tree": true, "mw-scroll-fade": true, "drop-root": drop()?.id === null && drop() !== null }}
        role="tree" aria-label="Files" tabIndex={-1} onKeyDown={(event) => listKeys(event, null)}
        onContextMenu={(event) => canHold && ctx.openContextMenu(event, [...addEntries(null), "separator", pasteEntry(null)])}
        onDragOver={(event) => dropAt(event, null)}
        onDrop={(event) => {
          const at = drop();
          setDrop(null);
          if (!at) return;
          event.preventDefault();
          if (dragged !== null) void move(dragged, at.id);
          else takeFrom(event, at.id);
        }}>
        <Show when={tree.loaded} fallback={
          <Show when={source.local && tree.error} fallback={<Skeleton kind="list" header={false} />}>
            <p class="code-hint">{openFolder?.shown}: {userMessage(desktopError(tree.error))}</p>
            <div class="code-open-actions">
              <button class="mw-button mw-box" onClick={pickFolder}>Open folder...</button>
              <button class="mw-button mw-box" onClick={closeFolder}>Close it</button>
            </div>
          </Show>
        }>
          <Index each={shownRows.shown()}>{(row) => <Row id={row().id} depth={row().depth} loading={row().loading} />}</Index>
          <Show when={!rows().length}>
            <p class="code-hint">{openFolder ? "This folder is empty." : opening ? "No shared files yet. Add one, or open a folder or file of this computer." : "No files yet. Add one or drop files here."}</p>
            <Show when={opening && !openFolder}>
              <div class="code-open-actions">
                <button class="mw-button mw-box" onClick={pickFolder}>Open folder...</button>
                <button class="mw-button mw-box" onClick={pickFile}>Open file...</button>
              </div>
            </Show>
          </Show>
        </Show>
      </div>
      <Show when={importing() ?? notice()}>{(text) => <p class="code-note mw-fade-in">{text()}</p>}</Show>
      <Show when={docs.open()}><DocsPanel ctx={ctx} place={place} docs={docs} auto={auto} model={ahead.state()} /></Show>
      <ResizeHandle edge="right" label="Resize explorer" setWidth={setTreeWidth} save={saveTreeWidth} />
    </aside>
    <main class="code-main">
      <div class="code-tabs-row">
      <PaneButton panes={panes} pane="explorer" icon="folder" label="Explorer" />
      <div class="code-tabs mw-scroll-fade" ref={tabsBox}>
        <For each={open()}>{(id) => <Show when={fileOf(id)}>{(file) =>
          <button classList={{ "code-tab": true, active: active() === id }} title={source.local ? pathOf(file()) : undefined} onClick={(event) => pressTab(id, event)} onAuxClick={(event) => event.button === 1 && close(id, event)}>
            <Icon name="code-file" size={14} /><span>{file().name}</span>
            <TabClose onClose={() => close(id)}>
              <Show when={source.dirty(id)} fallback={<Icon name="close" size={12} />}><span class="code-dirty" /></Show>
            </TabClose>
          </button>}</Show>}</For>
      </div>
      <Show when={tools}>
        <div class="code-run-buttons">
          <button class="icon-button" title="Run (the last run, or this file)" aria-label="Run" onClick={runDefault}><Icon name="play" /></button>
          <button class="icon-button" title="Run something else" aria-label="Run menu" onClick={runMenu}><Icon name="expanded" size={14} /></button>
          <button class="icon-button" classList={{ on: panelShown(place) }} title="Terminal" aria-label="Terminal" onClick={toggleTerminal}><Icon name="terminal" /></button>
        </div>
      </Show>
      <div class="code-run-buttons">
        <Show when={previewKind() && !missing() && !unsupported()}>
          <button class="icon-button" classList={{ on: previewing() }} aria-pressed={previewing()}
            title={previewing() ? "Show the code" : previewKind() === "svg" ? "Show the picture" : "Show the rendered document"}
            aria-label="Preview" onClick={() => setPreviewing(!previewing())}><Icon name="docs-preview" /></button>
        </Show>
        <HistoryControls history={ctx.history} onError={fail} />
        <ShortcutsButton ctx={ctx} keymaps={[codeKeymap, filesKeymap, renameKeymap, deleteKeymap, historyKeymap]} hints={hints} />
      </div>
      </div>
      <ConfirmPrompt open={!!toDelete()} anchor={deleting()?.row} confirmLabel={source.local ? "Move to trash" : "Delete"}
        question={toDelete() ? deleteQuestion(toDelete()!) : ""}
        onConfirm={() => {
          const file = toDelete();
          setDeleting(null);
          if (file) void run(() => remove(file));
        }}
        onCancel={() => setDeleting(null)} />
      <ConfirmPrompt open={confirming() !== null} confirmLabel="Run"
        question={confirming() ? `${ctx.users.get(confirming()!.updatedBy).displayName} set "${confirming()!.name}" to run: ${confirming()!.command}  Run it on this computer?` : ""}
        onConfirm={() => {
          const config = confirming();
          setConfirming(null);
          if (!config) return;
          approve(place, config.id, config.command);
          void startRun(config.name, config.command);
        }}
        onCancel={() => setConfirming(null)} />
      <div class="code-editor-host">
        <div class="code-monaco" style={{ visibility: blank() ? "hidden" : "visible" }} ref={host} />
        <Show when={!editorReady() || loading()}><div class="code-overlay"><Skeleton kind="document" header={false} /></div></Show>
        <Show when={outside()} keyed>{(target) => <OutsideFile target={target} onClose={() => setOutside(null)} />}</Show>
        <Show when={editorReady() && !loading() && shownImage()} keyed>{(file) =>
          <div class="code-overlay code-media"><ImageViewer file={file} /></div>
        }</Show>
        <Show when={editorReady() && !loading() && media()?.kind !== "image" && media()} keyed>{(m) =>
          <div class="code-overlay code-media">{m.kind === "video" ? <VideoViewer file={m.file} /> : <AudioViewer file={m.file} />}</div>
        }</Show>
        <Show when={editorReady() && !loading() && markdownShown()}>
          <div class="code-overlay code-media markdown-scroll mw-scroll-fade">
            <Markdown source={liveText()} class="markdown-document" files={markdownFiles} />
          </div>
        </Show>
        <Show when={editorReady() && !loading() && missing()}>{(state) =>
          <div class="code-overlay code-empty">
            <p>{state() === "fetching" ? "Getting this file from the members who have it…" : "No member online has this file right now."}</p>
            <Show when={state() === "unavailable"}>
              <button class="mw-button mw-box" onClick={() => { const f = selected(); if (f?.kind === "file") void openText(f); }}><Icon name="refresh" />Try again</button>
            </Show>
          </div>
        }</Show>
        <Show when={editorReady() && !loading() && !missing() && !media() && (!selected() || unsupported())}>
          <div class="code-overlay code-empty">{unsupported() ? "This file is binary or too large to edit here." : "Open a file to start editing."}</div>
        </Show>
      </div>
      <Show when={tools && panelShown(place) && (terminals[place]?.length ?? 0) > 0}>
        <TerminalPanel place={place} onNew={newTerminal} />
      </Show>
      <Notice message={error()} onDismiss={() => setError("")} />
      <div class="code-status">
        <button class="code-problems-button" classList={{ on: problemsOpen() }} title="Problems" aria-label="Problems" onClick={toggleProblems}>
          <Icon name="error" size={14} /><span>{count("error")}</span><Icon name="warning" size={14} /><span>{count("warning")}</span>
        </button>
        <Show when={selected()} fallback={<span />}>{(file) =>
          <Select value={languageOf(file().name, file().language)} label="Language" disabled={!canEdit() || unsupported()}
            options={languages.map(([value, label]) => ({ value, label }))}
            onChange={(language) => { editor?.setLanguage(language); void run(() => source.setLanguage(file(), language)); }} />}
        </Show>
        <Show when={languageState()}>{(state) =>
          <LanguageStatus state={state()} on={featuresEnabled()} onSwitch={(on) => { coded(); setFeaturesOn(place, on); }} onRestart={restartFeatures}
            install={lackingHere() ?? (lspInstall() && serverFor(languageOf(selected()?.name ?? "", selected()?.language)) === lspInstall()!.serverId ? lspInstall() : null)}
            onInstall={() => void installServer()} libraries={librariesHere()} />}
        </Show>
        <Show when={suggestionsOn() && selected()}>
          <AiStatus workspaceId={ctx.workspace.id} state={suggestions.state()} reading={ahead.state() === "reading"} away={models.awayText()} canAsk={canSuggest()} onAsk={() => editor?.suggestNow()} />
        </Show>
        <Show when={aiOn("text")}><ModelSwitch models={models} /></Show>
        <Show when={!canEdit() || readOnly()}><span title={readOnly() ?? undefined}>Read only</span></Show>
        <Show when={selected() && !unsupported() && !narrow()}><span>Ln {position().line}, Col {position().column}</span></Show>
        <Show when={selected() && source.dirty(selected()!.id)}><span>{source.local ? "Unsaved" : "Saving…"}</span></Show>
      </div>
    </main>
    <DropHint show={fileDrop.over() && (canEdit() || !!opening)} label={opening ? "Drop a folder or files to open them here" : "Drop files, folders or a .zip to add them"} />
    <UnsavedPrompt unsaved={unsaved()} onClose={() => setUnsaved(null)} />
    <ConflictPrompt conflict={conflict()} onClose={() => setConflict(null)} onOverwrite={(id) => void saveFile(id, true)} onReload={(id) => void disk?.reload(id).catch(fail)} />
  </div>;
}
