import { For, Index, Show, createEffect, createMemo, createSignal, on, onCleanup, onMount, untrack } from "solid-js";
import Notice from "../../../ui/Notice";
import { chordLabel, historyKeymap, renameKeymap } from "../../../core/keymap";
import ShortcutsButton from "../../ShortcutsButton";
import { codeKeymap } from "./keys";
import { createStore, reconcile } from "solid-js/store";
import * as Y from "yjs";
import { userMessage } from "../../../api/client";
import { contentBlob, hasContent, refHash, whenKept } from "../../../core/content";
import { desktop, desktopError } from "../../../core/desktop";
import { devBuild } from "../../../core/devBuild";
import { safeName } from "../../../core/fileNames";
import { historyKeys } from "../../../core/history";
import { copyLink } from "../../../core/links";
import { narrow } from "../../../core/ui";
import { showToast } from "../../../core/notices";
import { fromBase64, openLiveText, toBase64 } from "../../../core/liveText";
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
import NewFileForm from "../NewFileForm";
import Collapse from "../../../ui/Collapse";
import { fromDrop, fromPicked } from "../files/folders";
import { addFile, addFolder, isTextBlob, moveFile, removeFiles, renameFile, restoreFiles, saveTextCopy, setLanguage, type CodeFile } from "./data";
import { createSuggestions, suggestionTarget } from "./ai";
import AiStatus from "./AiStatus";
import ModelSwitch from "./ModelSwitch";
import { createSuggestionModels } from "./suggestionModels";
import { aiOn } from "../../../core/ai";
import { attachFixes, attachServer, createEditor, languageOf, languages, problemsOf, setBuiltInChecks, setInlineSource, setOpener, type CodeEditor, type Problem } from "./editor";
import FindPanel from "./FindPanel";
import { findNames, folderHits, nameIndex, searchStore, type Found, type Hit, type NameEntry, type NamesFound } from "./search";
import { createCodeTree } from "./tree";
import { createProgressive } from "../../../ui/progressive";
import { fileUri, startLsp, uriKey, type LspDiagnostic, type LspProgress, type LspSession } from "./lsp";
import { addedAt, exchangeText, fixedText, prepareFix, type FileFix } from "./fixFiles";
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
import { openTerminal, panelShown, showPanel, terminals } from "./terminals";
import {
  findMode, rememberedExpanded, rememberedOpen, rememberExpanded, rememberOpen, saveTreeWidth, setFindMode, setTreeWidth, treeWidth, type FindMode,
} from "./panels";
import { importFiles } from "./transfer";
import { createTreeStop, treeKeys, treeRow, treeRowOf } from "../../../ui/treeKeys";
import TabClose from "./TabClose";
import "../views.css";
import "./code.css";

type OpenText = ReturnType<typeof openLiveText>;
type Drop = { id: number | null; inside: boolean };
// A folder's own row, or (`loading`) the placeholder under an opened folder whose entries are on their way.
type TreeRow = { id: number; depth: number; loading?: boolean };
const textLimit = 1024 * 1024;
const lspLanguage = (language: string) => (language === "shell" ? "shellscript" : language);
// How a name is spelled in the run folder, and in a file:// address of it.
const runName = (file: CodeFile) => safeName(file.name);
const uriName = (file: CodeFile) => safeName(file.name).toLowerCase();

export default function CodeView(props: { context: ChannelContext }) {
  const ctx = props.context;
  const api = ctx.api;
  const tree = createCodeTree(api, ctx.channel.id);
  const place = `${ctx.workspace.id}:${ctx.channel.id}`;
  // Someone coded in this channel just now: its language features keep running (activity.ts).
  const coded = () => noteActivity(place);
  const [open, setOpen] = createSignal<number[]>(rememberedOpen(place));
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
  const [expanded, setExpanded] = createStore<Record<number, boolean>>(Object.fromEntries(rememberedExpanded(place).map((id) => [id, true])));
  const [renaming, setRenaming] = createSignal<number | null>(null);
  const [drop, setDrop] = createSignal<Drop | null>(null);
  const [importing, setImporting] = createSignal<string | null>(null);
  const [tick, setTick] = createSignal(0);
  // Where the new-file form is shown: a folder id, null for the root, undefined while closed.
  const [newFileIn, setNewFileIn] = createSignal<number | null | undefined>(undefined);
  const [dirty, setDirty] = createStore<Record<number, boolean>>({});
  const canEdit = () => ctx.can("edit_content");
  const fail = (e: unknown) => setError(userMessage(e));
  // Desktop only: the channel's run folder, language servers, Run and terminals.
  const tools = !!desktop?.code;
  const runs = createRuns(api, ctx.channel.id);
  const [folder, setFolder] = createSignal<string | null>(null);
  const [lspNote, setLspNote] = createSignal("");
  const [lspInstall, setLspInstall] = createSignal<ServerInstall | null>(null);
  // The C++ standard library, where clangd runs without one (`c`: without C's headers too).
  const [lacking, setLacking] = createSignal<ServerInstall & { c: boolean } | null>(null);
  // Each language server's state, for the status bar: what runs it, whether it is busy, what it last said.
  const [serverStates, setServerStates] = createStore<Record<string, { status: LanguageStatusKind; program?: string; progress: LspProgress | null; message: string }>>({});
  const [ownProblems, setOwnProblems] = createSignal<Problem[]>([]);
  const [lspProblems, setLspProblems] = createStore<Record<string, Problem[]>>({});
  const [confirming, setConfirming] = createSignal<RunConfig | null>(null);
  // The run folder holds the channel's files (its first sync waits until the whole tree is loaded).
  const [synced, setSynced] = createSignal(false);
  createEffect(() => { if (tree.error) fail(tree.error); });

  const fileOf = (id: number) => tree.file(id);
  const ancestors = (id: number) => {
    const result: number[] = [];
    for (let at = fileOf(id)?.parentId; at != null && !result.includes(at); at = fileOf(at)?.parentId) result.push(at);
    return result;
  };
  const pathOf = (file: CodeFile) => [...ancestors(file.id).reverse().map((id) => fileOf(id)?.name ?? ""), file.name].join("/");
  // Where a file is in the run folder (electron/codeTools.js writes each name through the same safeName).
  const segmentsOf = (file: CodeFile) => [...ancestors(file.id).reverse().map((id) => fileOf(id)?.name ?? ""), file.name].map(safeName);
  // Where the editor says a file is: in the run folder on desktop, else at a project-shaped address of the channel's
  // own, so imports between its files resolve the same way.
  const ownRoot = `/makework/${ctx.workspace.id}/${ctx.channel.id}`;
  const projectRoot = () => folder() ?? ownRoot;
  const uriFor = (file: CodeFile) => fileUri(`${projectRoot()}/${segmentsOf(file).join("/")}`);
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
  let treeBox: HTMLDivElement | undefined;
  // Opened folders load when they come into view (remembered ones too, once the folders above them have loaded).
  createEffect(() => {
    for (const row of rows()) if (row.loading && !tree.status(row.id)) void tree.ensure(row.id).catch(fail);
  });
  const selected = () => (active() === null ? undefined : fileOf(active()!));
  const uniqueName = (parentId: number | null, wanted: string) => {
    const taken = new Set(tree.children(parentId).map((file) => file.name.toLowerCase()));
    if (!taken.has(wanted.toLowerCase())) return wanted;
    const dot = wanted.lastIndexOf(".");
    const [stem, ext] = dot > 0 ? [wanted.slice(0, dot), wanted.slice(dot)] : [wanted, ""];
    for (let n = 2; ; n++) if (!taken.has(`${stem} ${n}${ext}`.toLowerCase())) return `${stem} ${n}${ext}`;
  };

  const select = (id: number) => {
    const current = open().includes(id) ? open() : [...open(), id];
    setOpen(current);
    rememberOpen(place, current);
    setActive(id);
  };
  const close = (id: number, event?: MouseEvent) => {
    event?.stopPropagation();
    const next = open().filter((openId) => openId !== id);
    setOpen(next);
    rememberOpen(place, next);
    if (active() === id) setActive(next.at(-1) ?? null);
  };
  const [createdId, setCreatedId] = createSignal<number>();
  createEffect(() => {
    const id = createdId();
    if (id === undefined || !fileOf(id)) return;
    setCreatedId(undefined);
    select(id);
  });
  // Remembered tabs are loaded with the folders above them; files deleted since, or by someone else later, leave the tabs.
  const [revealed, setRevealed] = createSignal(false);
  onMount(() => void tree.reveal(open()).then(() => setRevealed(true), fail));
  createEffect(() => {
    if (!revealed()) return;
    const present = open().filter((id) => fileOf(id)?.kind === "file");
    if (present.length !== open().length) {
      setOpen(present);
      rememberOpen(place, present);
    }
    if (active() !== null && !present.includes(active()!)) setActive(present.at(-1) ?? null);
  });

  const run = async (action: () => Promise<unknown>) => {
    setError("");
    try { await action(); } catch (e) { fail(e); }
  };
  const rememberFolders = () => rememberExpanded(place, Object.keys(expanded).map(Number));
  const setFolderOpen = (id: number, on: boolean) => {
    setExpanded(id, on || undefined!);
    rememberFolders();
    if (on) void tree.ensure(id).catch(fail);
  };
  const expand = (id: number | null) => id !== null && !expanded[id] && setFolderOpen(id, true);

  const add = (kind: "file" | "folder", parentId: number | null) => {
    if (kind === "file") return setNewFileIn(parentId);
    return run(async () => {
      await tree.ensure(parentId);
      const { id } = await addFolder(api, ctx.channel.id, parentId, uniqueName(parentId, "New folder"));
      ctx.history.push({ label: "Add folder", icon: "add", undo: () => removeFiles(api, [id]), redo: () => restoreFiles(api, [id]) });
      expand(parentId);
      setRenaming(id);
    });
  };
  const createFile = (name: string) => run(async () => {
    const parentId = newFileIn() ?? null;
    await tree.ensure(parentId);
    const { id } = await addFile(api, ctx.channel.id, parentId, uniqueName(parentId, name));
    ctx.history.push({ label: "Add file", icon: "add", undo: () => removeFiles(api, [id]), redo: () => restoreFiles(api, [id]) });
    setNewFileIn(undefined);
    expand(parentId);
    setCreatedId(id);
  });
  // A file dragged in from another code channel (or this one in another workspace) is copied here, Shift moves it.
  const takeFrom = (event: DragEvent, parentId: number | null) => {
    const payload = readCodePayload(event.dataTransfer);
    if (!payload || (payload.workspaceId === ctx.workspace.id && payload.channelId === ctx.channel.id)) return false;
    void run(async () => {
      const id = await dropCodeFile(payload, { workspaceId: ctx.workspace.id, channelId: ctx.channel.id, type: "code", parentId }, event.shiftKey);
      ctx.history.push({ label: "Copy file", icon: "add", undo: () => removeFiles(api, [id]), redo: () => restoreFiles(api, [id]) });
      expand(parentId);
    });
    return true;
  };
  const rename = async (file: CodeFile, name: string) => {
    const old = file.name;
    if (!name || name === old) return;
    await renameFile(api, file.id, name);
    ctx.history.push({ label: "Rename", icon: "rename", undo: () => renameFile(api, file.id, old), redo: () => renameFile(api, file.id, name) });
  };
  const remove = async (file: CodeFile) => {
    const id = file.id;
    await removeFiles(api, [id]);
    ctx.history.push({ label: file.kind === "folder" ? "Delete folder" : "Delete file", icon: "delete", undo: () => restoreFiles(api, [id]), redo: () => removeFiles(api, [id]) });
  };
  const move = (id: number, parentId: number | null) => run(async () => {
    const file = fileOf(id);
    if (!file || file.parentId === parentId || id === parentId || (parentId !== null && ancestors(parentId).includes(id))) return;
    const old = file.parentId;
    await moveFile(api, id, parentId);
    ctx.history.push({ label: "Move", icon: "forward", undo: () => moveFile(api, id, old), redo: () => moveFile(api, id, parentId) });
    expand(parentId);
  });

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
  const fileDrop = createFileDrop((data) => {
    if (!canEdit()) return;
    void fromDrop(data).then((tree) => runImport(tree, null), fail);
  });
  createEffect(() => { if (notice()) { const timer = setTimeout(() => setNotice(""), 6000); onCleanup(() => clearTimeout(timer)); } });

  const menu = (event: MouseEvent, file: CodeFile) => ctx.openContextMenu(event, [
    ...(file.kind === "folder" ? [
      { label: "New file", icon: "add", disabled: !canEdit(), action: () => void add("file", file.id) },
      { label: "New folder", icon: "folder-add", disabled: !canEdit(), action: () => void add("folder", file.id) },
      { label: "Import into this folder", icon: "upload", disabled: !canEdit(), items: [
        { label: "Import files...", icon: "upload", action: () => pickImport(file.id, false) },
        { label: "Import a folder...", icon: "folder-upload", action: () => pickImport(file.id, true) },
      ] },
      "separator",
    ] : []),
    ...(canEdit() ? [{ render: () => <RenameItem label="Rename" value={file.name} clean={(name) => name.trim()} onSave={(name) => rename(file, name)} /> }] : []),
    ...(file.kind === "file" ? [{ label: "Copy link", icon: "link", action: () => copyLink(ctx.linkTo({ kind: "file", id: file.id })) }] : []),
    ...(canEdit() ? ["separator" as const, { render: () => <ConfirmItem label={file.kind === "folder" ? "Delete with contents" : "Delete"} question={`Delete ${file.name}?`} onConfirm={() => remove(file)} /> }] : []),
  ] as MenuEntry[]);

  // The open file's text, saved as a plain copy shortly after typing stops (and at once when the file is left).
  let host!: HTMLDivElement;
  let editor: CodeEditor | undefined;
  let current: { file: CodeFile; live: OpenText } | undefined;
  let persistTimer: ReturnType<typeof setTimeout> | undefined;
  let stopSelection: (() => void) | undefined;
  let reveal: { id: number; offset: number; length: number } | null = null;
  let revealLine: { id: number; line: number; column: number } | null = null;
  // The file about to open that shows its menu of fixes at the caret.
  let fixing: number | null = null;
  let lspClose: (() => void) | undefined;
  let seq = 0;
  // The file the last openText was for.
  let opening: number | undefined;
  const persist = async (file: CodeFile, live: OpenText) => {
    clearTimeout(persistTimer);
    if (!canEdit() || !dirty[file.id]) return;
    const text = live.ytext.toString();
    setDirty(file.id, false);
    try {
      await saveTextCopy(api, file.id, file.name, text, ctx.workspace.id);
      // The run folder can hold a text that was never saved (undone since): no change of the tree corrects it.
      if (inFolder?.id === file.id && inFolder.text !== text) syncSoon();
    } catch (e) {
      setDirty(file.id, true);
      fail(e);
    }
  };
  const closeText = async () => {
    stopSelection?.();
    stopSelection = undefined;
    lspClose?.();
    lspClose = undefined;
    const shown = editor?.uri();
    if (shown) attachFixes(shown, null);
    const last = current;
    current = undefined;
    editor?.closeModel();
    if (!last) return;
    await last.live.flush();
    await persist(last.file, last.live);
    await last.live.close();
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
      if (!file?.hash || type?.kind !== "image") return null;
      const url = URL.createObjectURL(await contentBlob(file.hash, type.mime));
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
    if (!at || !live) return ctx.presence.set(null);
    const encode = (index: number) => toBase64(Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(live.live.ytext, index)));
    ctx.presence.set({ file: live.file.id, a: encode(at.anchor), h: encode(at.head) });
  };
  const openText = async (file: CodeFile) => {
    const mine = ++seq;
    opening = file.id;
    coded();
    await closeText();
    setUnsupported(false);
    setMissing(null);
    setMedia(null);
    setLoading(true);
    try {
      if (tools && folder() === null) setFolder(await desktop!.code!.folder(ctx.workspace.id, ctx.channel.id).catch(() => null));
      let seed = "";
      const hash = refHash(file.hash);
      if (hash && !(await hasContent(hash))) {
        setMissing("fetching");
        setLoading(false);
        const arrived = await whenKept(ctx.workspace.id, file.hash!);
        if (mine !== seq) return;
        if (!arrived) return setMissing("unavailable");
        setMissing(null);
        setLoading(true);
      }
      const type = mediaType(file.name);
      if (type && type.mime !== "image/svg+xml" && file.hash) {
        const hashUrl = file.hash;
        return setMedia({ kind: type.kind, file: { name: file.name, mimeType: type.mime, size: file.size, read: () => contentBlob(hashUrl, type.mime) } });
      }
      if (file.size > textLimit) return setUnsupported(true);
      if (file.hash) {
        const blob = await contentBlob(file.hash, "text/plain");
        if (blob.size > textLimit || !(await isTextBlob(blob))) return setUnsupported(true);
        seed = await blob.text();
      }
      const live = openLiveText({
        list: async () => (await api.call<{ rows: { id: number; data: string }[] }>("list-updates", { file_id: file.id })).rows,
        add: async (data, replaces) => (await api.call<{ id: number }>("add-update", { file_id: file.id, data, ...(replaces.length ? { replaces: JSON.stringify(replaces) } : {}) })).id,
        seed: async () => seed,
        subscribe: (refresh) => ctx.api.onEvent((event) => event.table === "code_updates" && refresh()),
        onError: fail,
      });
      await live.ready;
      if (mine !== seq) return void (await live.close());
      current = { file, live };
      editor?.openModel(file, live.ytext, !canEdit(), uriFor(file));
      if (canEdit()) attachFixes(editor!.uri()!, fixTarget);
      const connected = connectServer(file, live, mine);
      live.doc.on("update", (_update: Uint8Array, origin: unknown) => {
        setTick((n) => n + 1);
        if (origin === "seed" || origin === "remote") return;
        coded();
        setDirty(file.id, true);
        clearTimeout(persistTimer);
        persistTimer = setTimeout(() => void persist(file, live), 3000);
      });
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
    } catch (e) { fail(e); } finally { if (mine === seq) setLoading(false); }
  };

  // The run folder: a copy of the channel's files on this computer (the open file with its newest text), written
  // once the whole tree has loaded in the background, again shortly after it changes, and right before a Run or a
  // search (`now`: those load the rest of the tree at once).
  // `texts`: files just changed, whose new content the tree doesn't have yet.
  const syncFolder = async (now = false, texts?: Map<number, string>) => {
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
  createEffect(on([() => tree.complete, tree.changes], ([complete]) => tools && complete && syncSoon()));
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
      const label = serverLanguages[serverId].label;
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
          sessions.delete(serverId);
          setServerStates(serverId, { status: "stopped", progress: null, message });
          setLspNote(`${label}: ${message}`);
        },
      })).then((started) => {
        if (!("missing" in started)) {
          setServerStates(serverId, { status: "ready", program: started.program });
          if (serverId === "c") setLacking(started.library && {
            ...started.library, serverId: "c-library", action: "Add C++ standard library", manual: null, busy: false, failed: false,
          });
          return started;
        }
        setServerStates(serverId, { status: "missing", message: `Looked for ${started.missing.join(", ")}.` });
        setLspNote(`No ${label} language server was found (${started.missing.join(", ")}). Install one, or set its path in Settings > Plugins > Code.`);
        if (started.install || started.manual) setLspInstall({ serverId, action: "Install it for me", from: started.install, manual: started.manual, busy: false, failed: false });
        return null;
      }, (e) => {
        const message = userMessage(desktopError(e));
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
      reconnect(library ? "c" : install.serverId);
    } catch (e) {
      show({ busy: false, failed: true });
      setLspNote(`Installing ${install.from ?? "the language server"} failed: ${userMessage(desktopError(e))}`);
    }
  };
  const installServer = () => addServer((serverId) => desktop!.code!.installServer(serverId));
  // The library comes by itself; its button is for when that failed. clangd starting again tries again.
  createEffect(() => {
    const library = lackingHere();
    if (library && !library.busy && !library.failed && !libraryAdded) untrack(() => void installServer());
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
  const connectServer = async (file: CodeFile, live: OpenText, mine: number) => {
    const turn = ++connects;
    const uri = editor?.uri();
    if (!uri) return;
    const known = diagnostics.get(uriKey(uri));
    if (known) editor!.setDiagnostics(uri, known.list);
    const language = languageOf(file.name, file.language);
    await sessionFor(language)?.then(async (session) => {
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
        request: (method, params) => { flush(); return session.request(method, params); }, running: session.running,
        semanticLegend: session.semanticLegend, triggers: session.triggers, fixes: session.fixes,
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
    if (!tools || !synced()) return written.clear();
    const texts = new Map(written);
    written.clear();
    void syncFolder(false, texts).then(async () => {
      for (const session of sessions.values()) for (const uri of uris) (await session)?.saved(uri);
    }).catch(fail);
  };
  // Quick fixes that change other files. What they were made for is the run folder's copy, which servers and TypeScript
  // read (on the web, the channel's own).
  const fixTarget: FixTarget = {
    async read(uri) {
      const file = await fileAtUri(uri);
      if (!file) return null;
      const path = segmentsOf(file);
      return (await (tools ? diskFiles(ctx.workspace.id, ctx.channel.id) : treeFiles(tree)).load({ list: [], deep: [], read: [path] })).files[path.join("/")] ?? null;
    },
    async prepare(title, edits) {
      const fixes = await Promise.all(edits.map(async ({ uri, edits: changes, base }: FileEdits): Promise<FileFix> => {
        const file = await fileAtUri(uri);
        const text = base ?? (await fixTarget.read(uri));
        if (!file || text === null) throw new Error(`${decodeURIComponent(uri.split("/").pop() ?? "")} isn't a file of this channel, so the fix can't change it.`);
        return { file, edits: changes, base: text };
      }));
      const write = await prepareFix(api, ctx.workspace.id, fixes);
      return async () => {
        await write();
        for (const fix of fixes) written.set(fix.file.id, fixedText(fix));
        const exchange = async (back: boolean) => {
          for (const fix of fixes) {
            const [from, to] = back ? [fixedText(fix), fix.base] : [fix.base, fixedText(fix)];
            written.set(fix.file.id, await exchangeText(api, ctx.workspace.id, fileOf(fix.file.id) ?? fix.file, from, to));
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
    const disk = folder();
    if (!ready || !disk || !tools) return;
    const root = fileUri(disk);
    reloadProject(root);
    let stop: (() => void) | undefined;
    let closed = false;
    void desktop!.code!.watch(ctx.workspace.id, ctx.channel.id, (changes) => {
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
    if (!tools) return { label, status: "unavailable" };
    if (codeSetting("lsp") === false) return { label, status: "off", message: "Language servers are turned off in Settings > Plugins > Code." };
    const server = serverStates[serverId!];
    if (!server) return { label, status: "starting", message: lspNote() };
    const status = server.progress ? "indexing" : server.status;
    if (status === "ready" && lackingHere()) return { label, program: server.program, status, lacks: lackingHere()!.busy ? "Adding C++ library" : "No C++ library", message: lackingNote() };
    return { label, program: server.program, status, progress: server.progress, message: server.message || lspNote() };
  });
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
  setOpener((uri, line, column) => {
    const file = fileAtKey(uriKey(uri));
    if (file) {
      setOutside(null);
      openAt(file, line, column);
      return true;
    }
    const target = outsideTarget(uri, line, column);
    setOutside(target);
    return !!target;
  });
  createEffect(on(active, () => setOutside(null), { defer: true }));

  // AI suggestions, when turned on in the status bar or the plugin's settings.
  const suggestions = createSuggestions(ctx.workspace.id);
  setInlineSource(async (model, before, after, signal) =>
    (suggestionsOn() ? suggestions.ask(selected()?.name ?? model.name, model.language, before, after, signal) : ""));
  createEffect(() => editorReady() && editor?.setInline(suggestionsOn()));
  const models = createSuggestionModels(ctx.workspace.id, () => ctx.active(), () => suggestions.state().status);
  createEffect(on(() => JSON.stringify(suggestionTarget(ctx.workspace.id)), () => suggestions.reset(), { defer: true }));
  // What went wrong is told once until a request works again, not at every pause; the status bar keeps showing it.
  let told = "";
  createEffect(on(suggestions.state, (state) => {
    if (state.status === "ready" || state.status === "none") told = "";
    if (state.status !== "failed" || state.message === told) return;
    told = state.message;
    setError(`AI suggestion: ${told}`);
  }));
  const canSuggest = () => suggestionsOn() && canEdit() && selected()?.kind === "file" && !unsupported() && !media();
  onCleanup(() => {
    setInlineSource(null);
    setOpener(null);
  });

  // Run: this file with its language's usual command, or one of the channel's run configurations, in a terminal.
  const shell = () => (codeSetting("terminal.shell") as string | undefined) || undefined;
  const hasRoot = (name: string) => tree.children(null).some((file) => file.name.toLowerCase() === name.toLowerCase());
  const fileRun = () => {
    const file = selected();
    if (file?.kind !== "file") return null;
    const command = fileCommand(languageOf(file.name, file.language), segmentsOf(file).join("/"), hasRoot);
    return command ? { file, command } : null;
  };
  // Runs work on the channel's files as they are now, so only shells start in the project.
  const startRun = (title: string, command: string | null, project?: string) => run(async () => {
    await syncFolder(true);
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
  const toggleTerminal = () => ((terminals[place]?.length ?? 0) ? showPanel(place, !panelShown(place)) : newTerminal());
  const runsOpen = () => ctx.isSidePanelOpen("runs");
  const toggleRuns = () => ctx.toggleSidePanel("runs", "Run configurations", solidMount(() => (
    <RunPanel runs={() => runs.value} canEdit={canEdit} who={(id) => ctx.users.get(id).displayName}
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
      ...(projectOf(place) ? [{ label: "New terminal in the run folder", icon: "terminal", action: () => void startRun("Terminal", null) }] : []),
      { label: "Run configurations", icon: "settings", action: () => !runsOpen() && toggleRuns() },
      { label: "Open the run folder", icon: "folder", action: () => void desktop!.code!.openFolder(ctx.workspace.id, ctx.channel.id).catch(fail) },
    ] as MenuEntry[]);
  };

  // Other members' carets and selections in the open file.
  createEffect(() => {
    tick();
    const live = current;
    const others = ctx.presence.others();
    if (!editor || !live) return;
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
    for (const other of ctx.presence.others()) {
      const file = (other.state as { file?: number } | null)?.file;
      if (typeof file === "number") (map.get(file) ?? map.set(file, []).get(file)!).push(other.userId);
    }
    return map;
  });

  // TypeScript reads the project from the run folder on desktop, else from the channel's files (typescript/client.ts).
  if (tools) onMount(() => void desktop!.code!.folder(ctx.workspace.id, ctx.channel.id).then((path) => folder() ?? setFolder(path), () => {}));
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
  // The remembered tab's file is loaded after the editor on a first open.
  createEffect(on(() => selected()?.kind === "file", (isFile) => {
    const file = selected();
    if (isFile && editor && !current && file && opening !== file.id) void openText(file);
  }));
  onCleanup(() => {
    ctx.presence.set(null);
    void closeText().finally(() => editor?.dispose());
  });

  // A followed link opens its file.
  createEffect(() => {
    const target = ctx.target();
    if (target?.kind !== "file") return;
    const id = Number(target.id);
    void tree.reveal([id]).then((found) => {
      if (found.has(id) && fileOf(id)?.kind === "file") select(id);
      else setError("That file is no longer here.");
    }, fail);
  });

  const openHit = (hit: Hit) => {
    if (active() === hit.file.id && current) return editor?.reveal(hit.offset, hit.length);
    reveal = { id: hit.file.id, offset: hit.offset, length: hit.length };
    select(hit.file.id);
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
      const open = current ? { file: current.file, path: segmentsOf(current.file), text: current.live.ytext.toString() } : null;
      return { hits: folderHits(hits, (path) => entryIn(path, runName), open, query), missing };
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
    const first = findNames(nameEntries(), query);
    if (tree.complete) return first;
    show(first);
    await tree.hydrate(true);
    return cancelled() ? null : findNames(nameEntries(), query);
  };
  // A file found by name opens and shows in the explorer: its folders open and its row scrolls into view.
  const openFound = (file: CodeFile) => {
    for (const folder of ancestors(file.id)) expand(folder);
    select(file.id);
    const row = rows().find((r) => r.id === file.id);
    if (row) shownRows.reveal(row);
    requestAnimationFrame(() => treeBox?.querySelector(".code-tree-item.selected")?.scrollIntoView({ block: "nearest" }));
  };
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
  const keys = (event: KeyboardEvent) => {
    if (findKeys(event)) return;
    if (codeKeymap.is(event, "suggest") && canSuggest()) {
      event.preventDefault();
      editor?.suggestNow();
      return;
    }
    if (renameKeymap.is(event, "rename")) {
      const target = event.target as HTMLElement;
      if (target.closest(".monaco-editor, input, textarea") || !selected() || !canEdit()) return;
      event.preventDefault();
      setRenaming(selected()!.id);
    } else undoKeys(event);
  };

  const dropAt = (event: DragEvent, file: CodeFile | null) => {
    if (dragged === null) {
      if (!hasCodeFile(event.dataTransfer) || !canEdit()) return;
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
  const treeStop = createTreeStop(() => rows().filter((row) => !row.loading).map((row) => row.id), active);

  const Row = (row: TreeRow) => {
    const file = () => fileOf(row.id)!;
    return (
      <Show when={!row.loading} fallback={
        <div class="code-tree-item code-tree-loading" style={{ "--depth": row.depth }} aria-hidden="true">
          <span class="code-tree-spacer" /><Skeleton kind="line" />
        </div>
      }>
      <Show when={fileOf(row.id)}>
        <div classList={{ "code-tree-item": true, selected: active() === row.id, "drop-inside": drop()?.inside === true && drop()?.id === row.id, "drop-sibling": drop()?.inside === false && drop()?.id === file().parentId && file().kind === "file" }}
          role="treeitem" aria-level={row.depth + 1} aria-selected={active() === row.id}
          aria-expanded={file().kind === "folder" ? !!expanded[row.id] : undefined}
          tabIndex={treeStop.tabIndex(row.id)} ref={treeRow} onFocus={() => treeStop.focused(row.id)}
          onKeyDown={treeKeys({ activate: () => press(file()), toggle: () => toggleFolder(row.id), rename: () => canEdit() && setRenaming(row.id) })}
          style={{ "--depth": row.depth }} draggable={canEdit() && renaming() !== row.id}
          onClick={() => press(file())}
          onDblClick={() => canEdit() && setRenaming(row.id)}
          onContextMenu={(event) => menu(event, file())}
          onDragStart={(event) => { dragged = row.id; event.dataTransfer!.effectAllowed = "move"; event.dataTransfer!.setData("application/x-makework-code", String(row.id));
            if (file().kind === "file") event.dataTransfer!.setData(codeFileType, JSON.stringify({ workspaceId: ctx.workspace.id, channelId: ctx.channel.id, id: row.id })); }}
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
            <input class="code-rename" value={file().name} ref={(el) => queueMicrotask(() => { el.focus(); el.select(); })}
              onClick={(event) => event.stopPropagation()}
              onBlur={(event) => { const name = event.currentTarget.value.trim(); setRenaming(null); void run(() => rename(file(), name)); }}
              onKeyDown={(event) => {
                event.stopPropagation();
                if (event.key !== "Enter" && event.key !== "Escape") return;
                // Back to the row once the field is gone, so the keys go on in the tree.
                const treeItem = treeRowOf(event.currentTarget);
                if (event.key === "Escape") event.currentTarget.value = file().name;
                event.currentTarget.blur();
                treeItem?.focus();
              }} />
          </Show>
          <span class="code-viewers"><For each={(viewers().get(row.id) ?? []).slice(0, 3)}>{(id) => <Avatar user={ctx.users.get(id)} size={16} />}</For></span>
        </div>
      </Show>
      </Show>
    );
  };

  return <div class="code-view" role="presentation" tabIndex={-1} onKeyDown={keys} {...fileDrop.on}>
    <aside class="code-explorer" classList={panes.classes("explorer", "left")} style={{ width: treeWidth() === null ? undefined : `${treeWidth()}px` }}>
      <div class="code-explorer-head">
        <span>Explorer</span>
        <button class="icon-button" title="New file" aria-label="New file" disabled={!canEdit()} onClick={() => void add("file", null)}><Icon name="add" /></button>
        <button class="icon-button" title="New folder" aria-label="New folder" disabled={!canEdit()} onClick={() => void add("folder", null)}><Icon name="folder-add" /></button>
        <button class="icon-button" title="Import files or a folder" aria-label="Import" disabled={!canEdit() || importing() !== null} onClick={(event) => ctx.openContextMenu(event, [
          { label: "Import files...", icon: "upload", action: () => pickImport(null, false) },
          { label: "Import a folder...", icon: "folder-upload", action: () => pickImport(null, true) },
        ] as MenuEntry[])}><Icon name="upload" /></button>
        <button class="icon-button" classList={{ on: findOpen() }} aria-label="Search"
          title={`Search: in files (${chordLabel(codeKeymap.keysOf("find")[0] ?? "")}), by name (${chordLabel(codeKeymap.keysOf("find-file")[0] ?? "")})`}
          onClick={toggleFind}><Icon name="search" /></button>
      </div>
      <input ref={filePicker} type="file" multiple hidden onChange={(event) => { const picked = [...(event.currentTarget.files ?? [])]; event.currentTarget.value = ""; if (picked.length) void runImport(fromPicked(picked), importParent); }} />
      <input ref={folderPicker} type="file" hidden {...{ webkitdirectory: "" }} onChange={(event) => { const picked = [...(event.currentTarget.files ?? [])]; event.currentTarget.value = ""; if (picked.length) void runImport(fromPicked(picked), importParent); }} />
      <Collapse open={newFileIn() !== undefined}>
        <Show when={newFileIn() !== undefined}><NewFileForm class="code-new-file" onSave={createFile} onCancel={() => setNewFileIn(undefined)} /></Show>
      </Collapse>
      <div ref={treeBox} classList={{ "code-tree": true, "mw-scroll-fade": true, "drop-root": drop()?.id === null && drop() !== null }}
        role="tree" aria-label="Files" tabIndex={-1}
        onDragOver={(event) => dropAt(event, null)}
        onDrop={(event) => {
          const at = drop();
          setDrop(null);
          if (!at) return;
          event.preventDefault();
          if (dragged !== null) void move(dragged, at.id);
          else takeFrom(event, at.id);
        }}>
        <Show when={tree.loaded} fallback={<Skeleton kind="list" header={false} />}>
          <Index each={shownRows.shown()}>{(row) => <Row id={row().id} depth={row().depth} loading={row().loading} />}</Index>
          <Show when={!rows().length}><p class="code-hint">No files yet. Add one or drop files here.</p></Show>
        </Show>
      </div>
      <Show when={importing() ?? notice()}>{(text) => <p class="code-note mw-fade-in">{text()}</p>}</Show>
      <ResizeHandle edge="right" label="Resize explorer" setWidth={setTreeWidth} save={saveTreeWidth} />
    </aside>
    <main class="code-main">
      <div class="code-tabs-row">
      <PaneButton panes={panes} pane="explorer" icon="folder" label="Explorer" />
      <div class="code-tabs mw-scroll-fade">
        <For each={open()}>{(id) => <Show when={fileOf(id)}>{(file) =>
          <button classList={{ "code-tab": true, active: active() === id }} onClick={() => setActive(id)} onAuxClick={(event) => event.button === 1 && close(id, event)}>
            <Icon name="code-file" size={14} /><span>{file().name}</span>
            <TabClose onClose={() => close(id)}>
              <Show when={dirty[id]} fallback={<Icon name="close" size={12} />}><span class="code-dirty" /></Show>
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
        <ShortcutsButton ctx={ctx} keymaps={[codeKeymap, historyKeymap, renameKeymap]} hints={[["F2 in the editor", "Rename a symbol"]]} />
      </div>
      </div>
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
            onChange={(language) => { editor?.setLanguage(language); void run(() => setLanguage(api, file().id, language)); }} />}
        </Show>
        <Show when={languageState()}>{(state) =>
          <LanguageStatus state={state()} on={featuresEnabled()} onSwitch={(on) => { coded(); setFeaturesOn(place, on); }} onRestart={restartFeatures}
            install={lackingHere() ?? (lspInstall() && serverFor(languageOf(selected()?.name ?? "", selected()?.language)) === lspInstall()!.serverId ? lspInstall() : null)}
            onInstall={() => void installServer()} />}
        </Show>
        <Show when={suggestionsOn() && selected()}>
          <AiStatus workspaceId={ctx.workspace.id} state={suggestions.state()} away={models.awayText()} canAsk={canSuggest()} onAsk={() => editor?.suggestNow()} />
        </Show>
        <Show when={aiOn("text")}><ModelSwitch models={models} /></Show>
        <Show when={!canEdit()}><span>Read only</span></Show>
        <Show when={selected() && !unsupported() && !narrow()}><span>Ln {position().line}, Col {position().column}</span></Show>
        <Show when={selected() && dirty[selected()!.id]}><span>Saving…</span></Show>
      </div>
    </main>
    <DropHint show={fileDrop.over() && canEdit()} label="Drop files, folders or a .zip to add them" />
  </div>;
}
