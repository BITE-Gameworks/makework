// A paint channel: its projects and folders on the left, open projects as tabs, and the open one to paint on.
import { pastedByMiddleClick, watchMiddleButton } from "../../../ui/middlePaste";
import Notice from "../../../ui/Notice";
import { For, Index, Show, createEffect, createMemo, createSignal, on } from "solid-js";
import { userMessage } from "../../../api/client";
import { readJson, writeJson } from "../../../core/storage";
import { Icon } from "../../../theme/icons";
import Collapse from "../../../ui/Collapse";
import { isSaving } from "./saving";
import { paintKeymap } from "./keys";
import { ProgressBar } from "../../../ui/UploadList";
import { saveBlob } from "../../../ui/saveBlob";
import HistoryControls from "../../../ui/HistoryControls";
import StarterTiles from "../../../ui/StarterTiles";
import { flourish } from "../../../ui/flourish";
import { PaneButton, createPanes } from "../../../ui/narrowPanes";
import SliderField from "./SliderField";
import ResizeHandle from "../../../ui/ResizeHandle";
import Skeleton from "../../../ui/Skeleton";
import type { ChannelContext, MenuEntry, SourceItem } from "../../types";
import { panelWidth, savePanelWidth, setPanelWidth } from "../canvas/panels";
import TabClose from "../code/TabClose";
import { readPicture } from "../canvas/loadImage";
import { createSources, type FileLink } from "../media/sources";
import SourceTree from "../media/SourceTree";
import { isImageFile } from "./objects";
import "../canvas/canvas.css";
import "../code/code.css";
import "../design/design.css";
import { builtInBrushes, parseSettings, type Brush } from "./brushes";
import { addFolder, addLayer, addProject, moveFile, removeFile, renameFile, resizeFile, restoreFile, setFile, setLayer, tables } from "./data";
import { importedSize, createBrushes, createFiles, createPalettes, type PaintFile } from "./model";
import PaintEditor, { type EditorControls } from "./PaintEditor";
import Dialog from "../../../ui/Dialog";
import ProjectDialog, { type ProjectValues } from "./ProjectDialog";
import type { Credit } from "../../../core/credits";
import { creditValues, pastedCredits } from "./credits";
import { filesContent } from "./content";
import { makeCanvas, uploadPng } from "./raster";
import { renameKeymap } from "../../../core/keymap";
import "../views.css";
import "../media/effects.css";
import "../generate/generate.css";
import "./paint.css";

export default function PaintView(props: { context: ChannelContext }) {
  const ctx = props.context;
  const api = ctx.api;
  const channelId = ctx.channel.id;
  const canEdit = () => ctx.can("edit_content");
  const files = createFiles(api, channelId);
  const installed = createBrushes(api, channelId);
  const palettes = createPalettes(api, channelId);
  const panes = createPanes<"explorer">();
  const [error, setError] = createSignal("");
  const fail = (e: unknown) => setError(userMessage(e));

  const [links, setLinks] = createSignal<FileLink[]>([]);
  const sources = createSources(ctx, { table: tables.sources, usable: isImageFile, linked: links });
  const readSource = async (channelId: number, picked: SourceItem) => {
    const item = await sources.ready(channelId, picked);
    const blob = await filesContent(ctx.files).read(item.url);
    if (!blob) throw new Error(`${item.name} hasn't synced to this device yet.`);
    return readPicture(new File([blob], item.name, { type: item.mime }));
  };
  const pictureFromSource = async (channelId: number, item: SourceItem) => pictureFrom(await readSource(channelId, item), item.name.replace(/\.[^.]+$/, "") || "Image", target(), [{ title: item.name, link: { channelId, itemId: item.id } }]);
  const canPlace = () => !!activeFile() && canEdit();
  const place = (channelId: number, item: SourceItem) => controls!.place(channelId, item);

  const brushes = createMemo<Brush[]>(() => [
    ...builtInBrushes,
    ...installed.value.map((b) => ({ key: `installed:${b.id}`, name: b.name, settings: parseSettings(b.settings), tipUrl: b.tip || undefined, installedId: b.id })),
  ]);

  const byId = createMemo(() => new Map(files.value.map((f) => [f.id, f])));
  const openKey = `paint.open.${ctx.workspace.id}.${channelId}`;
  const [open, setOpen] = createSignal<number[]>(readJson(openKey, []));
  const lastActive = readJson<number | null>(`${openKey}.active`, null);
  const [active, setActive] = createSignal<number | null>(lastActive !== null && open().includes(lastActive) ? lastActive : open()[0] ?? null);
  createEffect(() => writeJson(openKey, open()));
  createEffect(() => writeJson(`${openKey}.active`, active()));
  // Projects opened as soon as they're made, before the list has them: they aren't deleted ones.
  const arriving = new Set<number>();
  // Projects deleted by someone close.
  createEffect(() => {
    if (!files.loaded) return;
    for (const id of arriving) if (byId().has(id)) arriving.delete(id);
    const live = open().filter((id) => arriving.has(id) || byId().get(id)?.kind === "file");
    if (active() !== null && !live.includes(active()!)) {
      const before = open().slice(0, open().indexOf(active()!)).filter((id) => live.includes(id));
      setActive(before.at(-1) ?? live[0] ?? null);
    }
    if (live.length !== open().length) setOpen(live);
  });
  const openFile = (id: number) => {
    if (!byId().has(id)) arriving.add(id);
    if (!open().includes(id)) setOpen([...open(), id]);
    setActive(id);
    panes.close();
  };
  const close = (id: number) => {
    const list = open().filter((x) => x !== id);
    setOpen(list);
    if (active() === id) setActive(list[list.length - 1] ?? null);
  };
  // A link to a picture opens it.
  createEffect(() => {
    const t = ctx.target();
    if (t?.kind === "picture" && files.loaded && byId().get(Number(t.id))?.kind === "file") openFile(Number(t.id));
  });
  const activeFile = () => (active() === null ? undefined : byId().get(active()!));

  // The explorer tree.
  const [expanded, setExpanded] = createSignal(new Set<number>(readJson<number[]>(`${openKey}.folders`, [])));
  createEffect(() => writeJson(`${openKey}.folders`, [...expanded()]));
  const toggle = (id: number) => {
    const next = new Set(expanded());
    if (!next.delete(id)) next.add(id);
    setExpanded(next);
  };
  const childrenOf = (parentId: number | null) => files.value.filter((f) => f.parentId === parentId)
    .sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name, undefined, { numeric: true }) : a.kind === "folder" ? -1 : 1));
  const rows = createMemo(() => {
    const out: { file: PaintFile; depth: number }[] = [];
    const walk = (parentId: number | null, depth: number) => {
      for (const f of childrenOf(parentId)) {
        out.push({ file: f, depth });
        if (f.kind === "folder" && expanded().has(f.id)) walk(f.id, depth + 1);
      }
    };
    walk(null, 0);
    return out;
  });
  const [selected, setSelected] = createSignal<number | null>(null);
  // New things go in the selected folder, or beside the selected project.
  const target = () => {
    const f = selected() === null ? undefined : byId().get(selected()!);
    return f ? (f.kind === "folder" ? f.id : f.parentId) : null;
  };
  // The list marks the picture that is open, not also one picked before it.
  createEffect(on(active, (id) => { if (id !== null) setSelected(id); }, { defer: true }));
  const [renaming, setRenaming] = createSignal<number | null>(null);
  const [creating, setCreating] = createSignal<{ parentId: number | null } | null>(null);
  const [resizing, setResizing] = createSignal<PaintFile | null>(null);
  const [dragged, setDragged] = createSignal<number | null>(null);
  const [dropAt, setDropAt] = createSignal<number | null | undefined>(undefined);
  const [rotation, setRotation] = createSignal(0);
  const [rotating, setRotating] = createSignal(false);
  createEffect(() => {
    void active();
    setRotation(0);
    setRotating(false);
  });
  let controls: EditorControls | null = null;
  let picker!: HTMLInputElement;
  let importParent: number | null = null;

  const uniqueName = (parentId: number | null, base: string) => {
    const taken = new Set(childrenOf(parentId).map((f) => f.name.toLowerCase()));
    let name = base;
    for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${base} ${n}`;
    return name;
  };

  const create = async (v: ProjectValues) => {
    const parentId = creating()?.parentId ?? null;
    setCreating(null);
    const { id } = await addProject(api, channelId, { parentId, name: uniqueName(parentId, v.name), width: v.width, height: v.height, scale: v.scale, background: v.background, pixelArt: v.pixelArt });
    if (parentId !== null) setExpanded(new Set([...expanded(), parentId]));
    openFile(id);
    ctx.history.push({ label: `New picture ${v.name}`, icon: "add", undo: () => removeFile(api, id), redo: () => restoreFile(api, id) });
  };

  const newFolder = async (parentId: number | null) => {
    const { id } = await addFolder(api, channelId, parentId, uniqueName(parentId, "New folder"));
    if (parentId !== null) setExpanded(new Set([...expanded(), parentId]));
    setSelected(id);
    setRenaming(id);
  };

  // Anywhere in the view, also while typing a number in a panel.
  const saveKey = (e: KeyboardEvent) => {
    if (!paintKeymap.is(e, "save")) return;
    e.preventDefault();
    if (!e.repeat) void controls?.saveNow().catch(fail);
  };
  // Undoes or redoes a step in its picture. The step may come from an editor closed since, so the one open now saves the
  // flattened picture.
  const stepIn = async (id: number, step: () => Promise<unknown>) => {
    if (active() !== id) openFile(id);
    await step();
    if (controls?.doc.file.id === id) controls.doc.onEdit?.();
  };
  // Images become projects, one pixel of the image to one unit.
  const pictureContext = (file: PaintFile): typeof ctx => ({
    ...ctx,
    history: {
      ...ctx.history,
      push(entry) {
        ctx.history.push({
          ...entry, label: entry.label + " · " + file.name,
          undo: () => stepIn(file.id, entry.undo),
          redo: () => stepIn(file.id, entry.redo),
        });
      },
    },
  });
  const pictureFrom = async (c: HTMLCanvasElement, name: string, parentId: number | null, credits: Credit[]) => {
    const hash = await uploadPng(c, `${name}.png`, filesContent(ctx.files));
    const { id } = await addProject(api, channelId, { parentId, name: uniqueName(parentId, name), ...importedSize(c.width, c.height), background: "", hash, ...creditValues(credits) });
    ctx.history.push({ label: "Create picture " + name, icon: "add", undo: () => removeFile(api, id),
      redo: async () => { await restoreFile(api, id); openFile(id); } });
    openFile(id);
  };
  // The color layer is over the lines and multiplies with them, so painting never covers them.
  const startDoodle = async () => {
    const { doodles, drawDoodle } = await import("./starter");
    const doodle = doodles[Math.floor(Math.random() * doodles.length)]!;
    const parentId = target();
    const page = drawDoodle(doodle);
    const hash = await uploadPng(page, `${doodle.name}.png`, filesContent(ctx.files));
    const { id, layer_id } = await addProject(api, channelId, { parentId, name: uniqueName(parentId, doodle.name), ...importedSize(page.width, page.height), background: "", hash });
    await setLayer(api, layer_id, { name: "Lines" });
    await addLayer(api, id, "Color here", 2, undefined, { blend: "multiply" });
    ctx.history.push({ label: `New picture ${doodle.name}`, icon: "add", undo: () => removeFile(api, id), redo: async () => { await restoreFile(api, id); openFile(id); } });
    openFile(id);
  };
  // Images on their way in, over all imports running now.
  const [importing, setImporting] = createSignal({ done: 0, total: 0, name: "" });
  // One step in the history, from when it was started: what is painted while images come in is undone before it. A
  // picture already open stays open, so nobody is taken away from what they are painting.
  const importImages = async (list: File[], parentId: number | null) => {
    if (!list.length) return;
    const made: number[] = [];
    const problems: string[] = [];
    let undone = false;
    setImporting((i) => ({ ...i, total: i.total + list.length }));
    ctx.history.push({
      label: list.length === 1 ? `Import ${list[0]!.name}` : `Import ${list.length} pictures`, icon: "upload",
      undo: async () => { undone = true; for (const id of made) await removeFile(api, id); },
      redo: async () => { undone = false; for (const id of made) await restoreFile(api, id); },
    });
    if (parentId !== null) setExpanded(new Set([...expanded(), parentId]));
    for (const file of list) {
      setImporting((i) => ({ ...i, name: file.name }));
      try {
        if (undone) continue;
        if (!/^image\//.test(file.type)) throw new Error(`${file.name} isn't an image.`);
        const bitmap = await createImageBitmap(file).catch(() => { throw new Error(`${file.name} couldn't be read.`); });
        const { width, height } = bitmap;
        const c = makeCanvas(width, height);
        c.getContext("2d")!.drawImage(bitmap, 0, 0);
        bitmap.close();
        const name = file.name.replace(/\.[^.]+$/, "") || "Image";
        const hash = await uploadPng(c, `${name}.png`, filesContent(ctx.files));
        const { id } = await addProject(api, channelId, { parentId, name: uniqueName(parentId, name), ...importedSize(width, height), background: "", hash, ...creditValues([{ title: file.name }]) });
        made.push(id);
        if (undone) await removeFile(api, id);
        else if (active() === null) openFile(id);
      } catch (e) {
        problems.push(userMessage(e));
        setError(problems.join(" "));
      } finally {
        setImporting((i) => (i.done + 1 === i.total ? { done: 0, total: 0, name: i.name } : { ...i, done: i.done + 1 }));
      }
    }
  };

  // A pasted image: with a picture open, the member picks a new layer or a new picture.
  const [pasted, setPasted] = createSignal<HTMLCanvasElement | null>(null);
  const pastedPicture = async (c: HTMLCanvasElement) => {
    setPasted(null);
    const f = activeFile();
    await pictureFrom(c, "Pasted", f ? f.parentId : target(), pastedCredits(c));
  };
  const pastedLayer = async (c: HTMLCanvasElement) => {
    setPasted(null);
    await controls?.pasteLayer(c);
  };
  watchMiddleButton();
  const paste = async (e: ClipboardEvent) => {
    if ((e.target as HTMLElement).closest("input, textarea, [contenteditable]") || !canEdit()) return;
    if (pastedByMiddleClick()) return e.preventDefault();
    const file = [...(e.clipboardData?.files ?? [])].find((f) => f.type.startsWith("image/"));
    if (!file) return;
    e.preventDefault();
    const bitmap = await createImageBitmap(file);
    const c = makeCanvas(bitmap.width, bitmap.height);
    c.getContext("2d")!.drawImage(bitmap, 0, 0);
    bitmap.close();
    if (activeFile() && controls?.canEdit()) setPasted(c);
    else await pastedPicture(c);
  };

  // Deleting the open picture opens the one above it in the list, else the one below.
  const remove = async (f: PaintFile) => {
    if (active() === f.id) {
      const pictures = rows().filter((r) => r.file.kind === "file").map((r) => r.file);
      const i = pictures.findIndex((p) => p.id === f.id);
      const next = pictures[i - 1] ?? pictures[i + 1];
      if (next) openFile(next.id);
    }
    await removeFile(api, f.id);
    ctx.history.push({ label: `Delete ${f.name}`, icon: "delete", undo: () => restoreFile(api, f.id), redo: () => removeFile(api, f.id) });
  };

  const rename = async (f: PaintFile, name: string) => {
    if (!name || name === f.name) return;
    await renameFile(api, f.id, name);
    ctx.history.push({ label: `Rename ${f.name}`, icon: "rename", undo: () => renameFile(api, f.id, f.name), redo: () => renameFile(api, f.id, name) });
  };

  const move = async (id: number, parentId: number | null) => {
    const f = byId().get(id);
    if (!f || f.parentId === parentId || id === parentId) return;
    await moveFile(api, id, parentId);
    if (parentId !== null) setExpanded(new Set([...expanded(), parentId]));
    ctx.history.push({ label: `Move ${f.name}`, icon: "folder", undo: () => moveFile(api, id, f.parentId), redo: () => moveFile(api, id, parentId) });
  };

  // A project's picture is drawn by its editor: one that isn't open opens first.
  const pngOf = async (f: PaintFile, withBackground: boolean) => {
    openFile(f.id);
    for (let waited = 0; waited < 10_000 && !(controls?.doc.file.id === f.id && controls.doc.layers.length); waited += 100)
      await new Promise((done) => setTimeout(done, 100));
    if (controls?.doc.file.id !== f.id) throw new Error(`${f.name} didn't load.`);
    return controls.doc.png(withBackground);
  };
  const download = async (f: PaintFile, withBackground: boolean) => {
    saveBlob(await pngOf(f, withBackground), `${f.name}.png`);
    flourish(ctx.playSound);
  };
  const sendOn = async (f: PaintFile) =>
    ctx.share({ kind: "files", files: [{ file: new File([await pngOf(f, true)], `${f.name}.png`, { type: "image/png" }), from: { channelId: ctx.channel.id, itemId: f.id, how: "" } }], title: f.name });
  const saveTo = async (f: PaintFile, channelId: number) => {
    await ctx.sources!.add(channelId, new File([await pngOf(f, true)], `${f.name}.png`, { type: "image/png" }));
  };

  const resize = async (f: PaintFile, v: ProjectValues) => {
    setResizing(null);
    if (!controls) return;
    const before = { width: f.width, height: f.height, scale: f.scale };
    const { w, h } = { w: Math.max(1, Math.round(v.width * v.scale)), h: Math.max(1, Math.round(v.height * v.scale)) };
    const offset = { x: Math.round((w - controls.doc.w) / 2), y: Math.round((h - controls.doc.h) / 2) };
    const [old, next] = await Promise.all([
      controls.doc.resized({ w: controls.doc.w, h: controls.doc.h }, "canvas"),
      controls.doc.resized({ w, h }, v.how, offset),
    ]);
    const doc = controls.doc;
    const apply = (size: typeof before, layers: typeof next) => resizeFile(api, f.id, size, layers)
      .then(() => doc.onEdit?.());
    const after = { width: v.width, height: v.height, scale: v.scale };
    await apply(after, next);
    ctx.history.push({ label: `Resize ${f.name}`, icon: "normalize-size", undo: () => apply(before, old), redo: () => apply(after, next) });
  };

  const menu = (e: MouseEvent, f: PaintFile | null) => {
    e.preventDefault();
    e.stopPropagation();
    if (f) setSelected(f.id);
    const into = f ? (f.kind === "folder" ? f.id : f.parentId) : null;
    const entries: MenuEntry[] = [
      ...(f?.kind === "file" ? [
        { label: "Open", icon: "channel-paint", action: () => openFile(f.id) },
        { label: "Download PNG", icon: "download", action: () => void download(f, true).catch(fail) },
        { label: "Download PNG without background", icon: "download", action: () => void download(f, false).catch(fail) },
        { label: "Send to...", icon: "share-to", action: () => void sendOn(f).catch(fail) },
        ...(sources.target() ? [{ label: `Save PNG to ${sources.target()!.name}`, icon: "upload", action: () => void saveTo(f, sources.target()!.id).catch(fail) }] : []),
        "separator" as const,
      ] : []),
      { label: "New picture", icon: "add", disabled: !canEdit(), action: () => setCreating({ parentId: into }) },
      { label: "New folder", icon: "folder-add", disabled: !canEdit(), action: () => void newFolder(into).catch(fail) },
      { label: "Import images...", icon: "upload", disabled: !canEdit(), action: () => { importParent = into; picker.click(); } },
      ...(f ? [
        "separator" as const,
        { label: "Rename", icon: "rename", disabled: !canEdit(), action: () => setRenaming(f.id) },
        ...(f.parentId !== null ? [{ label: "Move to the top", icon: "folder-up", disabled: !canEdit(), action: () => void move(f.id, null).catch(fail) }] : []),
        { label: "Delete", icon: "delete", disabled: !canEdit(), action: () => void remove(f).catch(fail) },
      ] : []),
    ];
    ctx.openContextMenu(e, entries);
  };

  const dropOn = (e: DragEvent, folder: number | null) => {
    const id = dragged();
    if (id === null && !e.dataTransfer?.types.includes("Files")) return;
    e.preventDefault();
    setDropAt(folder);
  };
  const drop = (e: DragEvent, folder: number | null) => {
    e.preventDefault();
    setDropAt(undefined);
    const id = dragged();
    setDragged(null);
    if (id !== null) return void move(id, folder).catch(fail);
    const list = [...(e.dataTransfer?.files ?? [])];
    if (list.length && canEdit()) void importImages(list, folder);
  };

  // The open pictures' tabs and the open one's settings: under the editor's toolbar, or alone with none open.
  const tabsRow = () => (
    <div class="code-tabs-row">
      <PaneButton panes={panes} pane="explorer" icon="folder" label="Pictures" />
      <div class="code-tabs mw-scroll-fade">
        <For each={open()}>{(id) => <Show when={byId().get(id)}>{(file) =>
          <button classList={{ "code-tab": true, active: active() === id }} onClick={() => setActive(id)} onAuxClick={(e) => e.button === 1 && close(id)}
            onContextMenu={(e) => menu(e, file())}>
            <Icon name="channel-paint" size={14} /><span class="paint-tab-name" title={file().name}>{file().name}<Show when={isSaving(id)}><span class="paint-saving" title="Saving">*</span></Show></span>
            <TabClose onClose={() => close(id)}><Icon name="close" size={12} /></TabClose>
          </button>}</Show>}</For>
      </div>
      <Show when={activeFile()}>
        {(f) => (
          <div class="code-run-buttons">
            <button class="icon-button" classList={{ on: f().pixelArt }} title="Pixel art: hard pixels" aria-label="Pixel art" aria-pressed={f().pixelArt} disabled={!canEdit()}
              onClick={() => void setFile(api, f().id, { pixel_art: !f().pixelArt }).catch(fail)}><Icon name="view-grid" /></button>
            <button class="icon-button" classList={{ on: f().grid }} title="Pixel grid (when zoomed in)" aria-label="Pixel grid" aria-pressed={f().grid}
              onClick={() => void setFile(api, f().id, { grid: !f().grid }).catch(fail)}><Icon name="paint-grid" /></button>
            <button class="icon-button" classList={{ on: rotating() || rotation() !== 0 }} data-paint-rotation="" title="Rotate canvas"
              aria-label="Rotate canvas" aria-expanded={rotating()} onClick={() => setRotating(!rotating())}><Icon name="rotate" /></button>
            <button class="icon-button" title="Size and resolution" aria-label="Size and resolution" disabled={!canEdit()} onClick={() => setResizing(f())}><Icon name="normalize-size" /></button>
            <button class="icon-button" title="Download PNG" aria-label="Download PNG" onClick={() => void download(f(), true).catch(fail)}><Icon name="download" /></button>
            <button class="icon-button" title="Send to a channel, such as a post in Socials" aria-label="Send to a channel" onClick={() => void sendOn(f()).catch(fail)}><Icon name="share-to" /></button>
          </div>
        )}
      </Show>
      {/* With a picture open, undo and redo are in its toolbar. */}
      <Show when={!activeFile()}><div class="code-run-buttons"><HistoryControls history={ctx.history} onError={fail} /></div></Show>
    </div>
  );

  return (
    <div class="code-view paint-view" onPaste={(e) => void paste(e).catch(fail)} onKeyDown={saveKey}>
      <aside class="code-explorer" classList={panes.classes("explorer", "left")} style={{ width: panelWidth("paint.explorer") ? `${panelWidth("paint.explorer")}px` : undefined }}
        onKeyDown={(e) => {
          if (!renameKeymap.is(e, "rename") || (e.target as HTMLElement).closest("input, textarea") || selected() === null || !canEdit()) return;
          e.preventDefault();
          setRenaming(selected());
        }}>
        <div class="code-explorer-head">
          <span>Pictures</span>
          <button class="icon-button" title="New picture" aria-label="New picture" disabled={!canEdit()} onClick={() => setCreating({ parentId: target() })}><Icon name="add" /></button>
          <button class="icon-button" title="New folder" aria-label="New folder" disabled={!canEdit()} onClick={() => void newFolder(target()).catch(fail)}><Icon name="folder-add" /></button>
          <button class="icon-button" title="Import images as pictures" aria-label="Import images" disabled={!canEdit()} onClick={() => { importParent = target(); picker.click(); }}><Icon name="upload" /></button>
        </div>
        <input ref={picker} type="file" multiple hidden accept="image/*"
          onChange={(e) => { const list = [...(e.currentTarget.files ?? [])]; e.currentTarget.value = ""; void importImages(list, importParent); }} />
        <Collapse open={importing().total > 0}>
          <div class="paint-importing" role="status">
            <span>Importing {Math.min(importing().done + 1, importing().total)} of {importing().total}: {importing().name}</span>
            <ProgressBar value={importing().total ? importing().done / importing().total : 1} label="Importing pictures" />
          </div>
        </Collapse>
        <div class="code-tree mw-scroll-fade" classList={{ "drop-root": dropAt() === null }} role="tree" aria-label="Pictures" tabIndex={-1}
          onContextMenu={(e) => menu(e, null)} onDragOver={(e) => dropOn(e, null)} onDragLeave={() => setDropAt(undefined)} onDrop={(e) => drop(e, null)}>
          <Show when={files.loaded} fallback={<Skeleton kind="list" header={false} />}>
            <Index each={rows()}>
              {(row) => {
                const f = () => row().file;
                const folder = () => f().kind === "folder";
                return (
                  <div class="code-tree-item" classList={{ selected: selected() === f().id || active() === f().id, "drop-inside": folder() && dropAt() === f().id }}
                    style={{ "--depth": row().depth }} role="treeitem" aria-expanded={folder() ? expanded().has(f().id) : undefined}
                    draggable={canEdit() && renaming() !== f().id} onDragStart={() => setDragged(f().id)} onDragEnd={() => { setDragged(null); setDropAt(undefined); }}
                    onDragOver={(e) => { e.stopPropagation(); dropOn(e, folder() ? f().id : f().parentId); }}
                    onDrop={(e) => { e.stopPropagation(); drop(e, folder() ? f().id : f().parentId); }}
                    onClick={() => { setSelected(f().id); if (folder()) toggle(f().id); else openFile(f().id); }}
                    onContextMenu={(e) => menu(e, f())}>
                    <Show when={folder()} fallback={<span class="code-tree-spacer" />}>
                      <span class="code-chevron" classList={{ open: expanded().has(f().id) }}><Icon name="collapsed" size={14} /></span>
                    </Show>
                    <Icon name={folder() ? "code-folder" : "channel-paint"} size={14} />
                    <Show when={renaming() === f().id} fallback={<span class="code-tree-name">{f().name}<Show when={isSaving(f().id)}><span class="paint-saving" title="Saving">*</span></Show></span>}>
                      <input class="code-rename" value={f().name} aria-label="Name" ref={(el) => requestAnimationFrame(() => el.select())}
                        onClick={(e) => e.stopPropagation()}
                        onBlur={(e) => { setRenaming(null); void rename(f(), e.currentTarget.value.trim()).catch(fail); }}
                        onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") { e.currentTarget.value = f().name; e.currentTarget.blur(); } }} />
                    </Show>
                  </div>
                );
              }}
            </Index>
            <Show when={!rows().length}><p class="code-hint">No pictures yet. Make one, or drop images here.</p></Show>
          </Show>
        </div>
        <SourceTree ctx={ctx} sources={sources} canEdit={canEdit()} query="" what="pictures" hint="Connect a channel to place its pictures here. They follow new versions." onError={fail}
          onOpen={(channelId, item) => void (canPlace() ? place(channelId, item) : pictureFromSource(channelId, item)).catch(fail)}
          menu={(channelId, item) => [
            { label: `Place in ${activeFile()?.name ?? "the open picture"}`, icon: "image", disabled: !canPlace(), action: () => void place(channelId, item).catch(fail) },
            { label: "New picture from it", icon: "add", disabled: !canEdit(), action: () => void pictureFromSource(channelId, item).catch(fail) },
          ]} />
        <ResizeHandle edge="right" label="Resize pictures" setWidth={(w) => setPanelWidth("paint.explorer", w)} save={() => savePanelWidth("paint.explorer")} />
      </aside>
      <main class="code-main">
        <Show when={!activeFile()}>{tabsRow()}</Show>
        <Notice message={error()} onDismiss={() => setError("")} />
        <Show when={activeFile()} keyed fallback={
          <div class="code-empty paint-empty">
            <div class="paint-start">
              <p>{files.value.some((f) => f.kind === "file") ? "Open a picture to paint, or start a new one." : "Make a picture to start painting."}</p>
              <StarterTiles disabled={!canEdit()} onError={fail} starters={[
                { label: "Blank picture", hint: "Pick a size and go", icon: "add", run: async () => { setCreating({ parentId: target() }); } },
                { label: "A doodle to color in", hint: "Paint over the lines, they stay visible", icon: "channel-paint", run: startDoodle },
                { label: "Your own image", hint: "From this computer", icon: "upload", run: async () => { importParent = target(); picker.click(); } },
              ]} />
            </div>
          </div>
        }>
          {(f) => (
            <PaintEditor ctx={pictureContext(f)} file={f} sources={sources} onLinks={setLinks} brushes={brushes()} installed={installed.value} palettes={palettes.value}
              onError={setError} controls={(c) => (controls = c)} onNewPicture={(pixels, name, credits) => pictureFrom(pixels, name, f.parentId, credits)} rotation={rotation()} tabs={<>
                {tabsRow()}
                <Collapse open={rotating()}>
                  <div class="paint-rotation" data-paint-rotation="">
                    <SliderField label="Rotation" title="Rotate the view around the canvas center" min={-180} max={180}
                      value={rotation()} suffix="°" onChange={setRotation} />
                    <button class="mw-button mw-box" disabled={!rotation()} onClick={() => setRotation(0)}>Reset</button>
                  </div>
                </Collapse>
              </>} />
          )}
        </Show>
      </main>
      <Show when={creating()}>
        <ProjectDialog open={true} name="Untitled" onClose={() => setCreating(null)} onSave={(v) => void create(v).catch(fail)} />
      </Show>
      <Show when={resizing()}>
        {(f) => <ProjectDialog open={true} file={f()} onClose={() => setResizing(null)} onSave={(v) => void resize(f(), v).catch(fail)} />}
      </Show>
      <Dialog open={!!pasted()} title="Paste the image" onClose={() => setPasted(null)}>
        <p class="design-hint">{pasted() ? `${pasted()!.width} x ${pasted()!.height} pixels.` : ""} Add it to {activeFile()?.name ?? "this picture"} as a layer or an opacity mask, or make a new picture of it?</p>
        <div class="add-channel-row">
          <button ref={(el) => requestAnimationFrame(() => el.focus())} class="mw-button primary mw-box" onClick={() => void pastedLayer(pasted()!).catch(fail)}>New layer</button>
          <button class="mw-button mw-box" title="Fit brightness to the selection or layer as opacity" onClick={() => {
            const image = pasted()!;
            setPasted(null);
            void controls?.pasteAlpha(image).catch(fail);
          }}>Paste as alpha</button>
          <button class="mw-button mw-box" onClick={() => void pastedPicture(pasted()!).catch(fail)}>New picture</button>
          <button class="mw-button mw-box" onClick={() => setPasted(null)}>Cancel</button>
        </div>
      </Dialog>
    </div>
  );
}

