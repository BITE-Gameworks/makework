import { createMemo, For, Show, createEffect, createSignal, onCleanup, onMount } from "solid-js";
import { hasTextSelection } from "../../../ui/textSelection";
import Notice from "../../../ui/Notice";
import { pastedByMiddleClick, watchMiddleButton } from "../../../ui/middlePaste";
import IconSearch from "../../../ui/IconSearch";
import PhotoSearch, { photoName } from "../../../ui/PhotoSearch";
import { photoBox, type PhotoFit } from "../../../ui/photoFit";
import { photoCredit } from "../../../core/photoCredit";
import type { FoundPicture } from "../../../core/userServer";
import { fetchIcon } from "../../../ui/iconify";
import { isKiwiCopy, pastedLayers } from "./kiwiPaste";
import { ShownError, userMessage } from "../../../api/client";
import LinkPicker, { type Pick } from "../../../editor/LinkPicker";
import { historyKeys, keepFocus } from "../../../core/history";
import { historyKeymap, renameKeymap } from "../../../core/keymap";
import { copyLink } from "../../../core/linkText";
import { Icon } from "../../../theme/icons";
import HistoryControls from "../../../ui/HistoryControls";
import { flourish } from "../../../ui/flourish";
import UploadList from "../../../ui/UploadList";
import type { ChannelContext, MenuEntry } from "../../types";
import {
  addVariant, combineAsVariants, copyText, createComponent, createInstance, detachInstances, duplicate, finishText, flip, frameSelection, groupSelection, ungroup, nudge, paste, pasteForeign,
  resetOverrides, toggleLocked, toggleMask, toggleVisible, addNote, arrangeSelection, normalizable, normalizeSelection, rotateBy,
} from "./actions";
import type { Place } from "./ComponentSection";
import Player from "./Player";
import PrototypePanel from "./PrototypePanel";
import TabUnderline from "../../../ui/TabUnderline";
import { PaneButton, createPanes } from "../../../ui/narrowPanes";
import Canvas, { type CanvasControls } from "./Canvas";
import ZoomBar from "../canvas/ZoomBar";
import { createEditor, layers, type PanelTab, type Tool } from "./editor";
import LayersPanel from "./LayersPanel";
import { removeNodes, restoreNodes, tables, updateNodes } from "./data";
import { boxAt, defaultProps, solid, type Point, type Props } from "./model";
import PropertiesPanel from "./PropertiesPanel";
import { boneMenu, deleteBone, rigFrameOf } from "./rigActions";
import { createRigView } from "./rigView";
import Timeline from "./Timeline";
import { rigExportMenu } from "./rigExport";
import ToolPalette, { type ToolGroup } from "../../../ui/ToolPalette";
import { designHints, designKeymap, designTools as tools, keyLabel } from "./keys";
import ShortcutsButton from "../../ShortcutsButton";
import { panelWidth, savePanelWidth, setPanelWidth } from "./panels";
import { refreshRenders } from "../media/renders";
import { frameWork } from "./source";
import ResizeHandle from "../../../ui/ResizeHandle";
import { solidMount } from "../../solid";
import Select from "../../../ui/Select";
import "../views.css";
import "../media/keys.css";
import "./design.css";
import { copyToClipboard } from "../../../ui/clipboard";

const panelTabs: { id: PanelTab; label: string }[] = [{ id: "design", label: "Design" }, { id: "prototype", label: "Prototype" }];

// A design document: frames, shapes, text and images on an endless page, a layers list and properties.
export default function DesignView(props: { context: ChannelContext }) {
  const ctx = props.context;
  // A design is only usable with its images, so opening one keeps the channel synced on this device.
  ctx.files?.keep();
  const ed = createEditor(ctx);
  if (ctx.files) refreshRenders(ctx, tables.renders, (id) => frameWork(ctx.api, ctx.files!, ctx.channel.id, id));
  const panes = createPanes<"layers" | "properties">("design");
  const uploadPlace = `${ctx.workspace.id}:${ctx.channel.id}`;
  const [spaceDown, setSpaceDown] = createSignal(false);
  let canvas!: CanvasControls;
  let root!: HTMLDivElement;
  let picker!: HTMLInputElement;
  let menuAt: Point | null = null;

  const fail = (e: unknown) => ed.setError(e instanceof Error && !("code" in e) ? e.message : userMessage(e));
  const undoKeys = historyKeys(ctx.history, fail);
  keepFocus(ctx.history, () => root.querySelector<HTMLElement>(".design-board"));

  // `source` links an image to the export it was imported from (`refreshSource`); `density` is its pixels per unit;
  // `fit` places an image in the frame it lands in, instead of at its own size; `credits` are a found photo's.
  interface ImageOptions { source?: string | null; density?: number; fit?: PhotoFit; credits?: Props["credits"] }
  const addImages = (files: File[], at: Point, { source = null, density = 1, fit = "original", credits = [] }: ImageOptions = {}) => ed.run(async () => {
    const images = files.filter((f) => f.type.startsWith("image/"));
    if (images.length === 0) throw new Error("Only images can be added to a design.");
    const parent = ed.frameAt(at);
    let x = at.x;
    const ids: number[] = [];
    for (const file of images) {
      const id = await ctx.files!.upload(file, async (upload) => {
        const natural = { w: (upload.width ?? 300) / density, h: (upload.height ?? 200) / density };
        const scale = Math.min(1, 800 / Math.max(natural.w, natural.h));
        const width = natural.w * scale;
        const height = natural.h * scale;
        const frame = parent === null || fit === "original" ? null : ed.node(parent);
        const fitted = frame && photoBox(fit, frame.width, frame.height, natural.w, natural.h);
        const box = fitted ? { x: fitted.x, y: fitted.y, width: fitted.w, height: fitted.h, rotation: 0 }
          : boxAt({ origin: { x, y: at.y - height / 2 }, angle: 0 }, ed.world(parent), width, height);
        x += width + 20;
        const [added] = await ed.add([{
          kind: "image", name: file.name.replace(/\.[^.]+$/, ""), parent_id: parent, ...box, props: { ...defaultProps("image"), source, credits },
          url: upload.url, thumb: upload.thumb,
        }], "", false);
        return added;
      });
      if (id !== null && id !== undefined) ids.push(id);
    }
    if (ids.length === 0) return;
    ed.select(ids);
    ed.history.push({ label: `Add ${ids.length === 1 ? "image" : `${ids.length} images`}`, icon: "add",
      undo: () => removeNodes(ctx.api, ids), redo: () => restoreNodes(ctx.api, ids) });
  });

  // Another channel's export, as an image that keeps up with it.
  const [exportPicker, setExportPicker] = createSignal<{ at: { x: number; top: number; bottom: number }; world: Point } | null>(null);
  const pickExport = (at: { x: number; top: number; bottom: number }, world: Point) => setExportPicker({ at, world });
  const addExport = (pick: Pick, world: Point) => ed.run(async () => {
    if (!pick.embed) return;
    const { blob, scale } = await ctx.exportImage(pick.url);
    await addImages([new File([blob], `${pick.title}.png`, { type: "image/png" })], world, { source: pick.url, density: scale });
  });
  const refreshing = new Set<number>();
  const refreshSource = async (id: number) => {
    const n = ed.node(id);
    if (!n?.props.source || refreshing.has(id)) return;
    refreshing.add(id);
    try {
      const { blob } = await ctx.exportImage(n.props.source);
      const upload = await ed.storeFile(new File([blob], `${n.name}.png`, { type: "image/png" }));
      const now = ed.node(id);
      if (!now || upload.url === now.url) return;
      const height = upload.width && upload.height ? now.width * upload.height / upload.width : now.height;
      await updateNodes(ctx.api, new Map([[id, { url: upload.url, thumb: upload.thumb, height }]]));
    } finally {
      refreshing.delete(id);
    }
  };
  // Imported exports are brought up to date when the design opens, then every minute while it shows and when the
  // window comes back, so painting elsewhere (by a member or a bot) shows here; one whose source is gone keeps its
  // last picture.
  let refreshed = false;
  let checking = false;
  const refreshAll = async () => {
    if (checking || !ed.live.loaded || !ed.canEdit() || document.hidden) return;
    checking = true;
    try {
      const sourced = ed.live.value.filter((n) => n.kind === "image" && n.props.source).map((n) => n.id);
      for (const id of sourced) await refreshSource(id).catch(() => {});
    } finally {
      checking = false;
    }
  };
  createEffect(() => {
    if (refreshed || !ed.live.loaded || !ed.canEdit()) return;
    refreshed = true;
    void refreshAll();
  });
  const refreshTimer = setInterval(() => void refreshAll(), 60_000);
  const onFocus = () => void refreshAll();
  window.addEventListener("focus", onFocus);
  onCleanup(() => {
    clearInterval(refreshTimer);
    window.removeEventListener("focus", onFocus);
  });

  // Pasted SVG markup becomes a vector layer at its own size; an icon (`fit`) at that size, its currentColor tinted
  // with the ink that reads where it lands (changed later like any color).
  const addSvg = (markup: string, at: Point, icon?: { name: string; fit: number }) => ed.run(async () => {
    const doc = new DOMParser().parseFromString(markup, "image/svg+xml");
    const svg = doc.documentElement;
    if (svg.nodeName !== "svg") throw new Error("That isn't SVG.");
    const viewBox = (svg.getAttribute("viewBox") ?? "").split(/[\s,]+/).map(Number);
    const parent = ed.frameAt(at);
    let width = Number.parseFloat(svg.getAttribute("width") ?? "") || viewBox[2] || 100;
    let height = Number.parseFloat(svg.getAttribute("height") ?? "") || viewBox[3] || 100;
    if (icon) {
      const ratio = (viewBox[2] || 1) / (viewBox[3] || 1);
      [width, height] = ratio >= 1 ? [icon.fit, icon.fit / ratio] : [icon.fit * ratio, icon.fit];
    }
    const tint = icon && markup.includes("currentColor") ? solid(ed.inkIn(parent)) : null;
    const box = boxAt({ origin: { x: at.x - width / 2, y: at.y - height / 2 }, angle: 0 }, ed.world(parent), width, height);
    const ids = await ed.add([{ kind: "svg", name: icon?.name ?? "Vector", parent_id: parent, ...box, props: { ...defaultProps("svg"), svg: markup, tint } }],
      icon ? `Add icon ${icon.name}` : "Paste vector");
    ed.select(ids);
  });

  const addIcon = (name: string, at: Point) => ed.run(async () => {
    await addSvg(await fetchIcon(name), at, { name: name.split(":")[1] ?? name, fit: 48 / ed.view().zoom });
  });
  // Icons picked in the panel go where "Add icon here" was chosen (each next one to the right), else the view's middle.
  let iconSpot: Point | null = null;
  const insertIcon = (name: string) => {
    const at = iconSpot ?? canvas.toWorld(canvas.center());
    if (iconSpot) iconSpot = { x: iconSpot.x + 56 / ed.view().zoom, y: iconSpot.y };
    void addIcon(name, at);
  };
  const iconsPanel = "design-icons";
  const iconsView = () => solidMount(() => <IconSearch canEdit={ed.canEdit()} draggable onPick={insertIcon} />);
  const toggleIcons = () => {
    iconSpot = null;
    ctx.toggleSidePanel(iconsPanel, "Icons", iconsView());
  };
  // Photos picked in the panel go like icons: where "Add a photo here" was chosen, else the view's middle.
  let photoSpot: Point | null = null;
  const photosPanel = "design-photos";
  const insertPhoto = async (file: File, picture: FoundPicture, fit: PhotoFit) => {
    const at = photoSpot ?? canvas.toWorld(canvas.center());
    await addImages([new File([file], photoName(picture) + file.name.slice(file.name.lastIndexOf(".")), { type: file.type })], at, { fit, credits: [photoCredit(picture)] });
  };
  const photosView = () => solidMount(() => (
    <div class="design-photos">
      <PhotoSearch pictures={ctx.pictures!} onPick={insertPhoto} fitKey="design.findPhoto.fit" focus disabled={!ed.canEdit()} fail={fail} />
      <p class="mw-picture-hint">Fit applies when the photo lands in a frame.</p>
    </div>
  ));
  const togglePhotos = () => {
    photoSpot = null;
    ctx.toggleSidePanel(photosPanel, "Photos", photosView());
  };
  const photosHere = (at: Point) => {
    photoSpot = at;
    if (!ctx.isSidePanelOpen(photosPanel)) ctx.openSidePanel("Photos", photosView(), photosPanel);
  };
  const iconsHere = (at: Point) => {
    iconSpot = at;
    if (!ctx.isSidePanelOpen(iconsPanel)) ctx.openSidePanel("Icons", iconsView(), iconsPanel);
  };

  // Layers copied in another design app come as HTML, sometimes with text beside it: the layers win.
  const pasteLayers = async (html: string, at: Point) => {
    const nodes = await pastedLayers(html);
    if (!nodes) return false;
    await pasteForeign(ed, nodes, at);
    return true;
  };

  const pasteText = async (text: string, at: Point) => {
    if (await paste(ed, text)) return;
    if (/^\s*(<\?xml[^>]*>\s*)?<svg[\s>]/i.test(text)) await addSvg(text.trim(), at);
  };

  const pasteFromClipboard = (at: Point) => ed.run(async () => {
    const files: File[] = [];
    let text = "";
    let html = "";
    // Chromium strips comments from HTML read this way, and copied layers are in one, unless it is read unsanitized.
    const read = navigator.clipboard.read as (options?: { unsanitized?: string[] }) => Promise<ClipboardItems>;
    const items = await read.call(navigator.clipboard, { unsanitized: ["text/html"] }).catch((e: unknown) => {
      throw new ShownError("This app may not read the clipboard here. Paste with Ctrl+V instead.", { cause: e });
    });
    for (const item of items) {
      for (const type of item.types) {
        if (type.startsWith("image/") && type !== "image/svg+xml") files.push(new File([await item.getType(type)], `Pasted.${type.slice(6)}`, { type }));
        else if (type === "text/plain") text = await (await item.getType(type)).text();
        else if (type === "text/html") html = await (await item.getType(type)).text();
      }
    }
    if (isKiwiCopy(html)) await pasteLayers(html, at);
    else if (text) await pasteText(text, at);
    else if (files.length) await addImages(files, at);
    else throw new Error("There is nothing to paste.");
  });

  const copy = () => void copyToClipboard(copyText(ed));

  const zoomToSelection = () => {
    const rects = ed.topSelected().map(ed.worldBounds);
    if (rects.length) canvas.fit(rects);
  };
  const place: Place = {
    reveal: (ids) => {
      ed.select(ids);
      zoomToSelection();
    },
    center: () => canvas.toWorld(canvas.center()),
  };

  // Plays the page-level frame around the selection, else the first one.
  const pageFrame = (id: number) => [id, ...ed.ancestors(id)].reverse().find((a) => ed.node(a)?.kind === "frame");
  // A hint that goes away by itself, unlike errors from failed changes.
  const flash = (text: string) => {
    ed.setError(text);
    setTimeout(() => ed.error() === text && ed.setError(""), 4000);
  };
  const play = (frame?: number) => {
    if (ed.playing() !== null) return ed.setPlaying(null);
    const start = frame ?? ed.topSelected().map(pageFrame).find((id) => id !== undefined)
      ?? ed.children(null).find((id) => ed.node(id)!.kind === "frame" && ed.node(id)!.props.visible);
    if (start === undefined) return flash("Add a frame to play.");
    ed.setEditing(null);
    rigView.close();
    ed.setPlaying(start);
  };

  const rigView = createRigView(ed);
  // The rigged frame the selection is in, which the Animate button opens.
  const selectedRig = () => {
    const [first] = ed.topSelected();
    return first === undefined ? null : rigFrameOf(ed, first);
  };
  const toggleAnimate = () => {
    if (rigView.frame() !== null) return rigView.close();
    const frame = selectedRig();
    if (frame === null) return flash("Select a frame with bones (or a layer in it) to animate it.");
    rigView.open(frame);
  };

  const menu = (e: MouseEvent) => {
    const bone = ed.bone();
    if (bone) return ctx.openContextMenu(e, boneMenu(ed, bone.frame, bone.id));
    const has = ed.topSelected().length > 0;
    const many = ed.topSelected().length > 1;
    const can = ed.canEdit();
    const sel = () => ed.topSelected();
    const anyHidden = sel().some((id) => !ed.node(id)!.props.visible);
    const anyUnlocked = sel().some((id) => !ed.node(id)!.props.locked);
    const anyUnmasked = sel().some((id) => !ed.node(id)!.props.mask);
    const at = menuAt ?? canvas.toWorld(canvas.center());
    const text = !many && ed.node(sel()[0])?.kind === "text" ? sel()[0] : null;
    const source = !many ? ed.node(sel()[0])?.props.source ?? null : null;
    const pointer = { x: e.clientX, top: e.clientY, bottom: e.clientY };
    const entries: MenuEntry[] = has ? [
      ...(text !== null ? [{ label: "Edit text", icon: "design-text", disabled: !can, action: () => ed.setEditing(text) }, "separator" as const] : []),
      ...(source ? [
        { label: "Update from source", icon: "refresh", disabled: !can, action: () => void ed.run(() => refreshSource(sel()[0])) },
        { label: "Open source", icon: "link", action: () => ctx.openLink(source) },
        "separator" as const,
      ] : []),
      { label: "Copy", icon: "copy", action: copy },
      { label: "Paste", icon: "add", disabled: !can, action: () => void pasteFromClipboard(at) },
      { label: "Add icon here...", icon: "icons", disabled: !can, action: () => iconsHere(at) },
      { label: "Duplicate", icon: "copy", disabled: !can, action: () => void duplicate(ed) },
      { label: "Copy link", icon: "link", disabled: many, action: () => copyLink(ctx.linkTo({ kind: "node", id: sel()[0] })) },
      "separator",
      { label: "Bring to front", icon: "bring-to-front", disabled: !can, action: () => ed.reorder("front") },
      { label: "Bring forward", icon: "bring-to-front", disabled: !can, action: () => ed.reorder("forward") },
      { label: "Send backward", icon: "bring-to-front", disabled: !can, action: () => ed.reorder("backward") },
      { label: "Send to back", icon: "bring-to-front", disabled: !can, action: () => ed.reorder("back") },
      "separator",
      { label: "Flip horizontal", icon: "flip-h", disabled: !can, action: () => flip(ed, "x") },
      { label: "Flip vertical", icon: "flip-v", disabled: !can, action: () => flip(ed, "y") },
      { label: "Rotate 90°", icon: "rotate", disabled: !can, action: () => rotateBy(ed, 90) },
      ...(many ? [arrangeEntry(can)] : []),
      { label: "Group selection", icon: "design-group", disabled: !can, action: () => void groupSelection(ed) },
      ...(sel().some((id) => ed.node(id)!.kind === "group") ? [{ label: "Ungroup", icon: "design-ungroup", disabled: !can, action: () => void ungroup(ed) }] : []),
      { label: "Frame selection", icon: "design-frame", disabled: !can, action: () => void frameSelection(ed) },
      ...componentEntries(),
      { label: anyHidden ? "Show" : "Hide", icon: anyHidden ? "visible" : "hidden", disabled: !can, action: () => toggleVisible(ed) },
      { label: anyUnlocked ? "Lock" : "Unlock", icon: anyUnlocked ? "lock" : "unlock", disabled: !can, action: () => toggleLocked(ed) },
      { label: anyUnmasked ? "Use as mask" : "Stop masking", icon: "design-clip", disabled: !can, action: () => toggleMask(ed) },
      { label: "Zoom to selection", icon: "fullscreen", action: zoomToSelection },
      "separator",
      { label: many ? `Delete ${layers(sel().length)}` : "Delete", icon: "delete", danger: true, disabled: !can, action: () => ed.remove(sel()) },
    ] : [
      { label: "Add note here", icon: "diagram-note", disabled: !can, action: () => void addNote(ed, at) },
      { label: "Paste", icon: "add", disabled: !can, action: () => void pasteFromClipboard(at) },
      { label: "Add images...", icon: "image", disabled: !can, action: () => picker.click() },
      ...(ctx.pictures?.on("photos") ? [{ label: "Add a photo here...", icon: "photos", disabled: !can, action: () => photosHere(at) }] : []),
      { label: "Add an export...", icon: "link", disabled: !can, action: () => pickExport(pointer, at) },
      { label: "Add icon here...", icon: "icons", disabled: !can, action: () => iconsHere(at) },
      "separator",
      { label: "Select all", icon: "check", disabled: ed.children(null).length === 0, action: () => ed.select(ed.children(null)) },
      { label: "Fit everything", icon: "fit-all", action: () => canvas.fit() },
      { label: "Actual size", icon: "zoom-in", action: () => canvas.zoomTo(1) },
    ];
    ctx.openContextMenu(e, entries);
  };

  // Arranging and normalizing two or more layers, like a reference board.
  const arrangeItems = (can: boolean): MenuEntry[] => {
    const sizing = normalizable(ed).length < 2 || !can;
    return [
      { label: "Arrange optimally", icon: "layout-grid", disabled: !can, action: () => arrangeSelection(ed, "optimal") },
      { label: "Arrange in a row", icon: "arrange-row", disabled: !can, action: () => arrangeSelection(ed, "horizontal") },
      { label: "Arrange in a column", icon: "arrange-column", disabled: !can, action: () => arrangeSelection(ed, "vertical") },
      { label: "Arrange in a grid", icon: "view-grid", disabled: !can, action: () => arrangeSelection(ed, "grid") },
      "separator",
      { label: "Same height", icon: "normalize-height", disabled: sizing, action: () => normalizeSelection(ed, "height") },
      { label: "Same width", icon: "normalize-width", disabled: sizing, action: () => normalizeSelection(ed, "width") },
      { label: "Same size", icon: "normalize-size", disabled: sizing, action: () => normalizeSelection(ed, "size") },
    ];
  };
  const arrangeEntry = (can: boolean): MenuEntry => ({ label: "Arrange", icon: "layout-grid", items: arrangeItems(can) });

  const componentEntries = (): MenuEntry[] => {
    const sel = ed.topSelected();
    const can = ed.canEdit();
    const one = sel.length === 1 ? ed.node(sel[0]) : undefined;
    const instances = sel.filter((id) => ed.node(id)!.props.instanceOf !== null);
    const changed = sel.some((id) => (ed.node(id)!.props.instanceOf !== null ? ed.instanceLayers(id) : [id])
      .some((l) => ed.node(l)!.props.overrides.length > 0));
    return [
      ...(one?.props.main
        ? [{ label: "Create instance", icon: "design-instance", disabled: !can, action: () => void createInstance(ed, one.id) }]
        : sel.every((id) => ed.instanceOf(id) === null)
          ? [{ label: "Create component", icon: "design-component", disabled: !can, action: () => void createComponent(ed) }] : []),
      ...(one && one.props.instanceOf !== null && ed.node(one.props.instanceOf)?.props.main
        ? [{ label: "Go to main component", icon: "design-component", action: () => place.reveal([one.props.instanceOf!]) }] : []),
      ...(sel.length > 1 && sel.every((id) => ed.node(id)!.props.main)
        ? [{ label: "Combine as variants", icon: "design-component", disabled: !can, action: () => void combineAsVariants(ed) }] : []),
      ...(one?.props.main && ed.node(one.parentId)?.props.variantSet
        ? [{ label: "Add variant", icon: "add", disabled: !can, action: () => void addVariant(ed, one.id) }] : []),
      ...(changed ? [{ label: "Reset overrides", icon: "undo", disabled: !can, action: () => resetOverrides(ed) }] : []),
      ...(instances.length ? [{ label: "Detach instance", icon: "design-detach", disabled: !can, action: () => detachInstances(ed) }] : []),
    ];
  };

  const editingText = (e: Event) => {
    const el = e.target as HTMLElement;
    return !!el.closest("input, textarea, select, [contenteditable]:not([contenteditable=false])");
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (editingText(e)) return;
    // The canvas first: while the pen draws, undo takes back its last point.
    if (ed.canEdit() && canvas.key(e)) return e.preventDefault();
    undoKeys(e);
    if (e.defaultPrevented) return;
    const action = renameKeymap.is(e, "rename") ? "rename" : designKeymap.find(e);
    if (!action) return;
    const can = ed.canEdit();
    const sel = ed.topSelected();
    const done = run(action, sel, can);
    if (done !== false) e.preventDefault();
  };

  const nudges: Record<string, Point> = {
    "nudge-left": { x: -1, y: 0 }, "nudge-right": { x: 1, y: 0 }, "nudge-up": { x: 0, y: -1 }, "nudge-down": { x: 0, y: 1 },
  };
  // Runs a shortcut's action; false when it does nothing here, so the key keeps its usual meaning.
  const run = (action: string, sel: number[], can: boolean): unknown => {
    if (action.startsWith("tool-")) {
      const tool = action.slice(5) as Tool;
      if (!can && tool !== "move" && tool !== "hand") return false;
      return ed.setTool(tool);
    }
    const nudgeBy = nudges[action.replace("-far", "")];
    if (nudgeBy) {
      if (!sel.length || !can) return false;
      const step = action.endsWith("-far") ? 10 : 1;
      return nudge(ed, { x: nudgeBy.x * step, y: nudgeBy.y * step });
    }
    const editing = sel.length > 0 && can;
    switch (action) {
      case "pan": return setSpaceDown(true);
      case "delete": {
        const split = rigView.split();
        if (split) return void rigView.setSplit({ ...split, drawing: split.drawing.slice(0, -1) });
        const bone = ed.bone();
        if (bone && can) return deleteBone(ed, bone.frame, bone.id);
        return editing ? ed.remove(sel) : false;
      }
      case "escape":
        if (rigView.split()?.drawing.length) rigView.setSplit({ ...rigView.split()!, drawing: [] });
        else if (rigView.split()) rigView.setSplit(null);
        else if (rigView.meshEdit()) rigView.setMeshEdit(null);
        else if (ed.bone()) ed.setBone(null);
        else if (ed.tool() !== "move") ed.setTool("move");
        else if (sel.length === 1 && ed.node(sel[0])!.parentId !== null) ed.select([ed.node(sel[0])!.parentId!]);
        else ed.select([]);
        return false;
      case "select-all": return ed.select(sel.length ? ed.children(ed.node(sel[0])!.parentId) : ed.children(null));
      case "duplicate": return can ? void duplicate(ed) : false;
      case "frame-selection": return can ? void frameSelection(ed) : false;
      case "create-component": return editing ? void createComponent(ed) : false;
      case "detach": return editing ? detachInstances(ed) : false;
      case "play": return play();
      case "ungroup": return can ? void ungroup(ed) : false;
      case "group": return can ? void groupSelection(ed) : false;
      case "toggle-visible": return can ? toggleVisible(ed) : false;
      case "toggle-locked": return can ? toggleLocked(ed) : false;
      case "forward": return can ? ed.reorder("forward") : false;
      case "backward": return can ? ed.reorder("backward") : false;
      case "front": return can ? ed.reorder("front") : false;
      case "back": return can ? ed.reorder("back") : false;
      case "actual-size": return canvas.zoomTo(1);
      case "fit": return canvas.fit();
      case "zoom-selection": return zoomToSelection();
      case "zoom-in": return canvas.zoomBy(1.25);
      case "zoom-out": return canvas.zoomBy(1 / 1.25);
      case "rename":
        if (ed.bone() && can) return ed.renameBone();
        return sel.length === 1 && can ? ed.setRenaming(sel[0]) : false;
      case "select-parent": {
        const n = sel.length === 1 ? ed.node(sel[0]) : null;
        if (!n) return false;
        if (n.parentId !== null) ed.select([n.parentId]);
        return;
      }
      case "enter": {
        const n = sel.length === 1 ? ed.node(sel[0]) : null;
        if (!n) return false;
        if ((n.kind === "text" || n.kind === "path") && can) ed.setEditing(n.id);
        else if (ed.children(n.id).length) ed.select(ed.children(n.id));
        return;
      }
      case "flip-x": return editing ? flip(ed, "x") : false;
      case "flip-y": return editing ? flip(ed, "y") : false;
      case "note": return can ? void addNote(ed, canvas.toWorld(canvas.center())) : false;
      case "rotate": return editing ? rotateBy(ed, 90) : false;
    }
    return false;
  };

  // A followed link: select the layer and frame it once the document is loaded.
  let handled: unknown = null;
  createEffect(() => {
    const target = ctx.target();
    if (target?.kind !== "node" || target === handled || !ed.live.loaded) return;
    handled = target;
    const id = Number(target.id);
    if (!ed.node(id)) return ed.setError("That layer is no longer in this design.");
    ed.select([id]);
    queueMicrotask(zoomToSelection);
  });

  onMount(() => {
    const onKeyUp = (e: KeyboardEvent) => designKeymap.releases(e, "pan") && setSpaceDown(false);
    const here = (e: Event) => root.contains(document.activeElement) && !editingText(e) && !hasTextSelection();
    const onCopy = (e: ClipboardEvent) => {
      if (!here(e) || ed.topSelected().length === 0) return;
      e.preventDefault();
      e.clipboardData?.setData("text/plain", copyText(ed));
    };
    const onCut = (e: ClipboardEvent) => {
      if (!here(e) || ed.topSelected().length === 0 || !ed.canEdit()) return;
      onCopy(e);
      ed.remove(ed.topSelected(), "Cut");
    };
    watchMiddleButton();
    const onPaste = (e: ClipboardEvent) => {
      if (!here(e) || !ed.canEdit()) return;
      if (pastedByMiddleClick()) return e.preventDefault();
      e.preventDefault();
      const at = canvas.toWorld(canvas.center());
      const files = [...(e.clipboardData?.files ?? [])];
      const text = e.clipboardData?.getData("text/plain") ?? "";
      const html = e.clipboardData?.getData("text/html") ?? "";
      if (isKiwiCopy(html)) void ed.run(() => pasteLayers(html, at));
      else if (text) void ed.run(() => pasteText(text, at));
      else if (files.length) void addImages(files, at);
    };
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("copy", onCopy);
    window.addEventListener("cut", onCut);
    window.addEventListener("paste", onPaste);
    onCleanup(() => {
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("copy", onCopy);
      window.removeEventListener("cut", onCut);
      window.removeEventListener("paste", onPaste);
    });
  });

  onCleanup(ctx.history.pictured?.(async () => {
    if (!ed.live.value.length) return null;
    const [{ designSvg }, { drawSvg }] = await Promise.all([import("./quickSvg"), import("../canvas/export")]);
    return drawSvg(designSvg(ed.live.value, 320).svg, 1);
  }) ?? (() => {}));

  const locked = () => !ed.canEdit();
  const toolList = createMemo((): ToolGroup[] => [
    { label: "Draw", items: tools.map((t) => ({
      id: t.id, label: t.label, icon: t.icon, key: keyLabel(`tool-${t.id}`), hint: t.hint, on: () => ed.tool() === t.id,
      disabled: () => locked() && t.id !== "move" && t.id !== "hand", run: () => ed.setTool(t.id),
    })) },
    { label: "Add", items: [
      { id: "images", label: "Images", icon: "image", hint: "Adds pictures from this computer", disabled: locked, run: () => picker.click() },
      { id: "export", label: "Export", icon: "link", hint: "Adds an export from another channel, which follows its changes", disabled: locked, run: (e) => {
        const r = e.currentTarget.getBoundingClientRect();
        pickExport({ x: r.left, top: r.top, bottom: r.bottom }, canvas.toWorld(canvas.center()));
      } },
      { id: "note", label: "Note", icon: "diagram-note", key: keyLabel("note"), disabled: locked, run: () => void addNote(ed, canvas.toWorld(canvas.center())) },
      { id: "icons", label: "Icons", icon: "icons", hint: "Finds icons to drag in", on: () => ctx.isSidePanelOpen(iconsPanel), run: toggleIcons },
      ...(ctx.pictures?.on("photos") ? [{ id: "photos", label: "Photos", icon: "photos", hint: "Finds free photos to drag in", on: () => ctx.isSidePanelOpen(photosPanel), run: togglePhotos }] : []),
    ] },
    { label: "Arrange", items: [
      { id: "arrange", label: "Arrange", icon: "layout-grid", hint: "Lines up and spaces out 2 or more selected layers", disabled: () => locked() || ed.topSelected().length < 2,
        run: (e) => ctx.openContextMenu(e, arrangeItems(ed.canEdit())) },
    ] },
  ]);

  return (
    <div class="view design" role="presentation" ref={root} onKeyDown={onKeyDown}>
      <header class="view-header">
        <PaneButton panes={panes} pane="layers" icon="design-group" label="Layers" />
        <ToolPalette view="design" at="bar" groups={toolList()} openMenu={ctx.openContextMenu} />
        <Show when={ed.palettes.value.palettes.length > 1}>
          <div class="view-tools mw-box">
            <Select class="design-palette-switch" label="Palette shown (for everyone)" value={ed.activePalette()}
              prefix={<Icon name="design-palette" size={14} />}
              options={ed.palettes.value.palettes.map((p) => ({ value: p.id, label: p.name }))} onChange={ed.choosePalette} />
          </div>
        </Show>
        <div class="view-tools view-history mw-box">
          <HistoryControls history={ctx.history} onError={fail} />
        </div>
        <div class="view-tools mw-box">
          <button class="icon-button" classList={{ on: rigView.frame() !== null }} title="Animate the rig (timeline and parameters)" aria-label="Animate"
            aria-pressed={rigView.frame() !== null} disabled={rigView.frame() === null && selectedRig() === null} onClick={toggleAnimate}>
            <Icon name="design-animate" />
          </button>
          <button class="icon-button" classList={{ on: ed.playing() !== null }} title="Play (Ctrl+Alt+Enter)" aria-label="Play"
            aria-pressed={ed.playing() !== null} onClick={() => play()}>
            <Icon name="play" />
          </button>
        </div>
        <div class="view-tools view-panes mw-box">
          <ShortcutsButton ctx={ctx} keymaps={[designKeymap, historyKeymap, renameKeymap]} hints={designHints} />
          <PaneButton panes={panes} pane="properties" icon="settings" label="Properties" side="right" />
        </div>
        <Show when={exportPicker()}>
          {(p) => (
            <LinkPicker search={ctx.searchLinks} at={p().at} exportsOnly onClose={() => setExportPicker(null)}
              onPick={(pick) => { const world = p().world; setExportPicker(null); void addExport(pick, world); }} />
          )}
        </Show>
        <input ref={picker} type="file" accept="image/*" multiple hidden onChange={(e) => {
          void addImages([...(e.currentTarget.files ?? [])], canvas.toWorld(canvas.center()));
          e.currentTarget.value = "";
        }} />
      </header>
      <Notice message={ed.error()} onDismiss={() => ed.setError("")} />
      <div class="design-body">
        <div class="design-side" classList={panes.classes("layers", "left")} style={{ width: panelWidth("layers") ? `${panelWidth("layers")}px` : undefined }}>
          <LayersPanel editor={ed} onContextMenu={(e) => { menuAt = null; ed.setBone(null); menu(e); }} />
          <ResizeHandle edge="right" label="Resize layers" setWidth={(w) => setPanelWidth("layers", w)} save={() => savePanelWidth("layers")} />
        </div>
        <ToolPalette view="design" at="body" groups={toolList()} openMenu={ctx.openContextMenu} />
        <div class="design-center">
        <div class="design-stage">
          <Canvas editor={ed} context={ctx} spaceDown={spaceDown()} controls={(c) => (canvas = c)} rigView={rigView}
            onContextMenu={(e, at) => { menuAt = at; menu(e); }}
            onFiles={(files, at) => void addImages(files, at)}
            onIcon={(name, at) => void addIcon(name, at)}
            onFinishText={(id, text, isNew) => finishText(ed, id, text, isNew)} />
          <ZoomBar zoom={ed.view().zoom} onZoomOut={() => canvas.zoomBy(1 / 1.25)} onZoomIn={() => canvas.zoomBy(1.25)}
            onActual={() => canvas.zoomTo(1)} onFit={() => canvas.fit()} fitLabel="Fit everything"
            keys={{ out: keyLabel("zoom-out"), in: keyLabel("zoom-in"), actual: keyLabel("actual-size"), fit: keyLabel("fit") }} />
          <div class="design-uploads" onPointerDown={(e) => e.stopPropagation()}>
            <UploadList place={uploadPlace} />
          </div>
          <Show when={!ed.canEdit()}>
            <p class="design-readonly">You can look but not edit: you need the "Edit content" permission.</p>
          </Show>
        </div>
        <Show when={rigView.frame() !== null}>
          <Timeline editor={ed} view={rigView} openMenu={ctx.openContextMenu} exportMenu={() => rigExportMenu(ed, rigView)} />
        </Show>
        </div>
        <div class="design-side" ref={panes.ref("properties")} classList={panes.classes("properties", "right")} style={{ width: panelWidth("properties") ? `${panelWidth("properties")}px` : undefined }}>
          <div class="design-side-column">
            <nav class="settings-tabs design-tabs" aria-label="Panels">
              <For each={panelTabs}>
                {(t) => (
                  <button class="settings-tab" classList={{ active: ed.panelTab() === t.id }} aria-current={ed.panelTab() === t.id}
                    onClick={() => ed.setPanelTab(t.id)}>
                    {t.label}
                  </button>
                )}
              </For>
              <TabUnderline active={ed.panelTab()} />
            </nav>
            <Show when={ed.panelTab() === "prototype"} fallback={<PropertiesPanel editor={ed} place={place} rigView={rigView} onExported={() => flourish(ctx.playSound)}
              channelId={ctx.channel.id} onSend={(files, title) => ctx.share({ kind: "files", files, title })} />}>
              <p class="design-hint"><strong>Prototype mode</strong> · Select a layer to connect it to a destination frame. Use Play to test interactions.</p>
              <PrototypePanel editor={ed} onPlay={(frame) => play(frame)} />
            </Show>
          </div>
          <ResizeHandle edge="left" label="Resize properties" setWidth={(w) => setPanelWidth("properties", w)} save={() => savePanelWidth("properties")} />
        </div>
        <Show when={ed.playing()}>
          {(start) => <Player editor={ed} start={start()} onClose={() => {
            ed.setPlaying(null);
            root.querySelector<HTMLElement>(".design-board")?.focus({ preventScroll: true });
          }} />}
        </Show>
      </div>
    </div>
  );
}
