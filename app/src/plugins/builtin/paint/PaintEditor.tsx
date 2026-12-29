// One open project: its picture to paint on, the tools above it, and the panels beside it (tool, color, brushes, layers).
import { hasTextSelection } from "../../../ui/textSelection";
import { removeLayers, setImage, setMask } from "./data";
import { For, Index, Show, batch, createEffect, createMemo, createSignal, on, onCleanup, onMount, untrack, type JSX } from "solid-js";
import { ShownError, detailedMessage, userMessage } from "../../../api/client";
import HistoryControls from "../../../ui/HistoryControls";
import { keepFocus } from "../../../core/history";
import { chordLabel, historyKeymap, renameKeymap } from "../../../core/keymap";
import ResizeHandle from "../../../ui/ResizeHandle";
import { wheelPixels, wheelZoom } from "../../../ui/wheel";
import { createLive } from "../../live";
import type { ChannelContext, SourceItem } from "../../types";
import { clampZoom, zoomAt, type Viewport } from "../canvas/camera";
import { panelWidth, savePanelWidth, setPanelWidth } from "../canvas/panels";
import { fontStack } from "../canvas/fonts";
import ZoomBar from "../canvas/ZoomBar";
import type { ImageEffect, EffectValues } from "../../types";
import { rotatePoint, rotatedSize } from "./rotation";
import { Impasto } from "./impasto";
import { keepsLiquidMoving, LiquidStroke, modifyStroke } from "./modifiers";
import { pasteAlpha } from "../media/image/effects";
import type { AdjustHooks } from "./AdjustPanel";
import { adjustPixels, changesNothing, type Adjustment } from "../media/image/adjust";
import { StrokeRenderer, isPixelTip, pulled, tipMask, type Brush } from "./brushes";
import { isObject, loadProject, pixelSize, type InstalledBrush, type Layer, type Palette, type PaintFile } from "./model";
import { paintHints, paintKeymap } from "./keys";
import ShortcutsButton from "../../ShortcutsButton";
import { PaneButton, createPanes } from "../../../ui/narrowPanes";
import { writeClipboardImage } from "../../../core/clipboard";
import { filesContent } from "./content";
import type { Credit } from "../../../core/credits";
import { creditsOf, layerCredits, pastedCredits, rememberCopy } from "./credits";
import { layerOps } from "./layerOps";
import { frameLayers, ghosts, showsIn } from "./frames";
import { drawGradient } from "../media/image/gradient";
import { growMask } from "./selectMask";
import { ownerOf, unitOf, units } from "./layerTree";
import { PaintPanels, showToolTab } from "./Panels";
import {
  boxCorners, drawObject, isImageFile, kindOf, matrixOf, nameOf, parseObject, placedPicture, resizedBy, shapeFrom, sizeOf, sized, through, toBox, withVersion, type PaintObject, type ShapeObject,
} from "./objects";
import { maxBrush, type ToolHooks } from "./ToolPanel";
import { readPicture } from "../canvas/loadImage";
import { followSources, sourceDrag, type FileLink, type Sources } from "../media/sources";
import { draggedSource } from "../media/SourceTree";
import { PaintDoc, clampRegion, decode, drawShape, floodMask, hardenAlpha, makeCanvas, newLayer, uploadPng, type Preview, type Region, type ShapeKind } from "./raster";
import { markSaving } from "./saving";
import { RetouchStroke, type CloneSource } from "./retouch";
import {
  changedRegion, corners, crop, drawFloating, fillSelection, grown, inverted, joined, keepInside, lift, loopsPath, placed, rectPoints, selectionCanvas,
  selectionFromMask, selectionOf, type Floating, type Placement, type SelectMode, type Selection,
} from "./selection";
import { placements, symmetryCenter, symmetryCopies } from "./symmetry";
import { createAnimateSettings } from "./animateSettings";
import { ToneStroke } from "./tone";
import { WarpStroke } from "./warp";
import { focusWhenShown } from "../../../ui/focus";
import { brushSlot, maskTool, retouchTools, saveToolsSoon, setToolSettings, toolSettings, swapColors, toolGroups, tools, useColor, type RetouchTool, type Tool } from "./tools";
import type { GenerationHooks } from "./GeneratePanel";
import { generatingKey, maskBounds, objectMask, samSide, shareKey } from "./generate";
import { regionSegmenter } from "../canvas/regions";
import { ProgressBar } from "../../../ui/UploadList";
import ToolPalette, { type ToolGroup } from "../../../ui/ToolPalette";

type Segmenter = NonNullable<Awaited<ReturnType<NonNullable<ChannelContext["ai"]>["segmenter"]>>>;

export interface EditorControls {
  doc: PaintDoc;
  fit(): void;
  // Saves what was painted, without waiting for painting to stop.
  saveNow(): Promise<void>;
  // Adds the image as a new layer, in the middle and no larger than the picture, with the Move tool to place it.
  pasteAlpha(image: HTMLCanvasElement): Promise<void>;
  pasteLayer(image: CanvasImageSource & { width: number; height: number }): Promise<void>;
  // Puts a file from another channel on a layer of its own.
  place(channelId: number, item: SourceItem): Promise<void>;
  canEdit(): boolean;
}

const handleReach = 10;
const turnOffset = 24;
const turnStep = Math.PI / 12;

// Whether a point is inside a polygon (even-odd).
function inside(polygon: { x: number; y: number }[], p: { x: number; y: number }) {
  let hit = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i];
    const b = polygon[j];
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) hit = !hit;
  }
  return hit;
}
const imageDelay = 4000;
const maskDelay = 800;
// How often swelling, pinching and twirling go on while the pointer is pressed, in ms.
const warpEvery = 30;
// Earlier and later frames of the onion skin.
const ghostColors = ["rgb(230 60 60 / 0.6)", "rgb(50 110 240 / 0.6)"];

const isRetouch = (t: Tool): t is RetouchTool => (retouchTools as readonly string[]).includes(t);

export default function PaintEditor(props: {
  ctx: ChannelContext;
  file: PaintFile;
  brushes: Brush[];
  installed: InstalledBrush[];
  palettes: Palette[];
  sources: Sources;
  // Hears which files in other channels the picture's layers are from.
  onLinks(links: FileLink[]): void;
  onError(message: string): void;
  controls?(c: EditorControls): void;
  // Makes a project from pixels next to this one, and opens it.
  onNewPicture(pixels: HTMLCanvasElement, name: string, credits: Credit[]): Promise<void>;
  // The open pictures' tabs, under the toolbar.
  rotation: number;
  tabs?: JSX.Element;
}) {
  const ctx = props.ctx;
  // Others (members and bots) generating or upscaling in this picture, by name.
  const othersGenerating = () => ctx.presence.others()
    .filter((p) => typeof p.state === "object" && p.state !== null && !Array.isArray(p.state) && p.state[generatingKey] === props.file.id)
    .map((p) => {
      const share = (p.state as Record<string, unknown>)[shareKey];
      return { name: ctx.users.get(p.userId)?.displayName ?? "Someone", share: typeof share === "number" ? share : null };
    });
  const api = ctx.api;
  const canEdit = () => ctx.can("edit_content");
  const [version, setVersion] = createSignal(0);
  const panes = createPanes<"panels">("paint");
  const [renamingLayer, setRenamingLayer] = createSignal<number | null>(null);
  const doc = new PaintDoc(api, filesContent(ctx.files), props.file, () => {
    setVersion((n) => n + 1);
    redraw();
  });
  doc.onFail = (e) => fail(e);
  const project = createLive(api, { layers: [], stored: [], strokes: [] } as Awaited<ReturnType<typeof loadProject>>, () => props.file.id, () => loadProject(api, props.file.id));
  createEffect(() => {
    const value = project.value;
    // Copied, so a change to a layer's visibility, opacity or blend redraws too.
    void doc.sync(props.file, value.layers.map((l) => ({ ...l })), [...value.strokes], value.stored);
  });
  const layers = () => (version(), project.value.layers);
  const [activeLayer, setActiveLayer] = createSignal<number | null>(null);
  // A layer just made is picked once the list has it.
  let arrivingLayer: number | null = null;
  const pickLayer = (id: number) => {
    if (untrack(layers).some((l) => l.id === id)) setActiveLayer(id);
    else arrivingLayer = id;
  };
  createEffect(() => {
    const list = layers();
    if (list.some((l) => l.id === arrivingLayer)) {
      setActiveLayer(arrivingLayer);
      arrivingLayer = null;
      return;
    }
    if (!list.some((l) => l.id === activeLayer())) setActiveLayer(list[list.length - 1]?.id ?? null);
  });
  const layer = () => layers().find((l) => l.id === activeLayer()) ?? null;

  // With onion skin on, the picture shows only the frame the layer in use belongs to.
  const video = createAnimateSettings(ctx.workspace.id, props.file.id);
  const frames = createMemo(() => frameLayers(units(layers()), video.settings));
  const shownFrame = createMemo(() => {
    const unit = video.settings.onion ? unitOf(layers(), activeLayer()) : null;
    return unit && frames().some((f) => f.id === unit.id) ? unit.id : null;
  });
  const shows = () => {
    const id = shownFrame();
    return id === null ? undefined : (l: Parameters<typeof showsIn>[0]) => showsIn(l, id, video.settings);
  };
  const size = createMemo(() => pixelSize(props.file));

  const [view, setView] = createSignal<Viewport>({ x: 0, y: 0, zoom: 1 });
  const ratio = () => view().zoom / props.file.scale;
  const center = () => ({
    x: view().x + props.file.width * view().zoom / 2,
    y: view().y + props.file.height * view().zoom / 2,
  });
  const unrotate = (p: Point) => rotatePoint(p, center(), -props.rotation);
  let stage!: HTMLDivElement;
  let display!: HTMLCanvasElement;
  let frame = 0;
  let preview: Preview | null = null;
  // The color adjustment being tried, shown while nothing is being painted.
  let tone: Preview | null = null;
  const [effectRequest, setEffectRequest] = createSignal<{ effect: ImageEffect; amount: number; values?: EffectValues }>();
  const [progress, setProgress] = createSignal<number | null>(null);
  const [effectReady, setEffectReady] = createSignal(false);
  const [effectPreview, setEffectPreview] = createSignal<Preview | null>(null);
  const redraw = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (!display) return;
      if (display.width !== doc.w || display.height !== doc.h) {
        display.width = doc.w;
        display.height = doc.h;
      }
      if (gesture?.kind === "paint" && preview && !liquid && preview.buffer !== gesture.buffer) {
        const region = clampRegion(gesture.renderer.dirty, doc.w, doc.h);
        if (region) modifyStroke(gesture.buffer, doc.pixels(preview.layerId), region, toolSettings.modifiers, preview.buffer);
      }
      const active = preview ?? drying;
      const painting = gesture?.kind === "paint" ? gesture : null;
      const area = liquid ? liquidBounds : painting && clampRegion(painting.renderer.dirty, doc.w, doc.h);
      const m = toolSettings.modifiers;
      let shown = active ?? effectPreview() ?? tone;
      if (active?.mode === "over" && area && m.impasto && m.thickness) {
        shown = { ...active, shade: (ctx, layer, stroke) => {
          surfaceFor(active.layerId, layer).patch(layer, area, m.lightAngle, stroke, m.thickness, active.opacity, active.alphaLock, ctx);
        } };
      }
      doc.composite(display.getContext("2d")!, shown, true, shows());
      drawTiles();
    });
  };
  onCleanup(() => cancelAnimationFrame(frame));
  createEffect(on([shownFrame, () => [...video.settings.held], () => video.settings.hidden], redraw, { defer: true }));

  let onionView!: HTMLCanvasElement;
  createEffect(() => {
    void version();
    const id = shownFrame();
    const list = frames();
    const { onionOpacity, onionBefore, onionAfter, loop } = video.settings;
    if (!onionView) return;
    if (onionView.width !== doc.w || onionView.height !== doc.h) Object.assign(onionView, { width: doc.w, height: doc.h });
    const c = onionView.getContext("2d")!;
    c.clearRect(0, 0, doc.w, doc.h);
    if (id === null) return;
    const ghost = makeCanvas(doc.w, doc.h).getContext("2d")!;
    for (const { frame: at, away } of ghosts(list.findIndex((f) => f.id === id), list.length, { onionBefore, onionAfter, loop })) {
      doc.composite(ghost, null, false, (l) => l.id === list[at]!.id);
      ghost.globalCompositeOperation = "source-atop";
      ghost.fillStyle = ghostColors[away < 0 ? 0 : 1]!;
      ghost.fillRect(0, 0, doc.w, doc.h);
      c.globalAlpha = onionOpacity / Math.abs(away);
      c.drawImage(ghost.canvas, 0, 0);
    }
    c.globalAlpha = 1;
  });

  // Tiled view: the picture over and over behind itself, at the screen's resolution.
  let tilesView: HTMLCanvasElement | undefined;
  const drawTiles = () => {
    if (!toolSettings.tiled || !tilesView?.isConnected || !display.width) return;
    const w = Math.round(stage.clientWidth * devicePixelRatio);
    const h = Math.round(stage.clientHeight * devicePixelRatio);
    if (tilesView.width !== w || tilesView.height !== h) Object.assign(tilesView, { width: w, height: h });
    const c = tilesView.getContext("2d")!;
    const tiles = c.createPattern(display, "repeat");
    if (!tiles) return;
    const k = ratio() * devicePixelRatio;
    const origin = rotatePoint(view(), center(), props.rotation);
    tiles.setTransform(new DOMMatrix().translate(origin.x * devicePixelRatio, origin.y * devicePixelRatio).rotate(props.rotation).scale(k));
    c.clearRect(0, 0, w, h);
    c.imageSmoothingEnabled = !pixelated();
    c.fillStyle = tiles;
    c.fillRect(0, 0, w, h);
  };
  createEffect(on([view, () => props.rotation, () => toolSettings.tiled], drawTiles));

  // The view as it was last fitted: until it is moved, it follows the size of its pane.
  let fitted: ReturnType<typeof view> | undefined;
  const fit = () => {
    const box = stage?.getBoundingClientRect();
    if (!box || box.width === 0) return;
    const rotated = rotatedSize(props.file.width, props.file.height, props.rotation);
    const zoom = clampZoom(Math.min((box.width - 48) / rotated.width, (box.height - 48) / rotated.height));
    setView({ zoom, x: (box.width - props.file.width * zoom) / 2, y: (box.height - props.file.height * zoom) / 2 });
    fitted = view();
  };
  onMount(() => {
    requestAnimationFrame(fit);
    const resized = new ResizeObserver(() => {
      if (view() === fitted) fit();
      drawTiles();
    });
    resized.observe(stage);
    onCleanup(() => resized.disconnect());
    props.controls?.({ doc, fit, saveNow: () => saveNow(), pasteAlpha: (image) => colorAdjust.filter({
      label: "Paste as alpha",
      apply(data) {
        const mask = makeCanvas(data.width, data.height).getContext("2d")!;
        mask.drawImage(image, 0, 0, data.width, data.height);
        pasteAlpha(data.data, mask.getImageData(0, 0, data.width, data.height).data);
      },
    }, 1), pasteLayer: (image) => pasteLayer(image).catch(fail), place: (channelId, item) => placePicture(channelId, item), canEdit: () => canEdit() && editable() !== false });
  });
  createEffect(on(() => [props.file.width, props.file.height], () => requestAnimationFrame(fit), { defer: true }));
  const zoomBy = (factor: number) => {
    const box = stage.getBoundingClientRect();
    setView((v) => zoomAt(v, { x: box.width / 2, y: box.height / 2 }, v.zoom * factor));
  };
  // 1 pixel of the project to 1 pixel of the screen.
  const actualSize = () => {
    const box = stage.getBoundingClientRect();
    setView((v) => zoomAt(v, { x: box.width / 2, y: box.height / 2 }, props.file.scale / devicePixelRatio));
  };

  // Image generation's mask: saved with the project, shown tinted over the picture to everyone.
  const imagesOn = () => !!ctx.ai?.on("image");
  // Without image generation the tool is there while there is a mask, to clear it.
  const maskUsed = () => imagesOn() || hasMask();
  const shownTools = () => (maskUsed() ? [...tools, maskTool] : tools);
  let mask: HTMLCanvasElement | null = null;
  let maskView!: HTMLCanvasElement;
  const [hasMask, setHasMask] = createSignal(false);
  const maskCanvas = () => {
    if (!mask || mask.width !== doc.w || mask.height !== doc.h) mask = makeCanvas(doc.w, doc.h);
    return mask;
  };
  const showMask = () => {
    if (!maskView) return;
    if (maskView.width !== doc.w || maskView.height !== doc.h) Object.assign(maskView, { width: doc.w, height: doc.h });
    const c = maskView.getContext("2d")!;
    c.clearRect(0, 0, doc.w, doc.h);
    if (!mask || !hasMask()) return;
    c.globalCompositeOperation = "source-over";
    c.drawImage(mask, 0, 0);
    c.globalCompositeOperation = "source-in";
    const style = getComputedStyle(maskView);
    c.fillStyle = style.getPropertyValue("--mw-accent").trim() || "red";
    c.fillRect(0, 0, doc.w, doc.h);
    c.globalCompositeOperation = "source-over";
    const r = 5 / ratio();
    for (const p of segmentSession?.points ?? []) {
      c.beginPath();
      c.arc(p.x, p.y, r, 0, Math.PI * 2);
      c.fillStyle = p.include ? "#ffffff" : "#000000";
      c.fill();
      c.lineWidth = r / 2.5;
      c.strokeStyle = p.include ? "#000000" : "#ffffff";
      c.stroke();
    }
  };

  // The whole mask is saved a moment after it was last changed; a change by someone else in between gives way to it.
  let maskSaved = "";
  let maskTimer: ReturnType<typeof setTimeout> | undefined;
  let maskSaving: Promise<void> | null = null;
  let maskUnsharable = false;
  const saveMask = async () => {
    clearTimeout(maskTimer);
    maskTimer = undefined;
    const at = props.file;
    const current = mask && hasMask() && maskBounds(mask) ? mask : null;
    const ref = current ? await uploadPng(current, "mask.png", doc.content) : "";
    if (ref === maskSaved && ref === at.mask) return;
    await setMask(api, at.id, ref);
    maskSaved = ref;
  };
  const maskChanged = () => {
    if (!canEdit() || maskUnsharable) return;
    clearTimeout(maskTimer);
    maskTimer = setTimeout(() => {
      maskTimer = undefined;
      const before = maskSaving;
      const saving = (async () => {
        await before;
        await saveMask();
      })().catch((e) => {
        // Said once: each stroke would say it again.
        maskUnsharable = e instanceof ShownError;
        fail(e);
      }).finally(() => { if (maskSaving === saving) maskSaving = null; });
      maskSaving = saving;
    }, maskDelay);
  };
  const maskInUse = () => maskTimer !== undefined || !!maskSaving || gesture?.kind === "mask";
  onCleanup(() => { if (maskTimer !== undefined) void saveMask().catch(() => {}); });
  createEffect(on([() => props.file.mask, size], ([ref, { w, h }]) => {
    // A mask of another size is from before a resize; undoing that brings it back.
    if (mask && (mask.width !== w || mask.height !== h)) maskSaved = "";
    else if (ref === maskSaved) return;
    if (maskInUse()) return;
    let gone = false;
    onCleanup(() => { gone = true; });
    void (async () => {
      const image = await decode(ref, doc.content);
      if (gone || maskInUse()) return image?.close();
      if (ref && !image) return;
      let next: HTMLCanvasElement | null = null;
      if (image && image.width === w && image.height === h) {
        next = makeCanvas(w, h);
        next.getContext("2d")!.drawImage(image, 0, 0);
      }
      image?.close();
      segmentRun++;
      setSegmentBusy(null);
      segmentSession = null;
      mask = next;
      maskSaved = ref;
      setHasMask(!!next);
      showMask();
    })().catch(() => {});
  }));

  // Masks from clicks or a box (Segment Anything, through ctx.ai): the picture is looked at once per change to it, and
  // each object found is added to the mask as it was before the object was started.
  type SegmentPoint = Point & { include: boolean };
  let segmentSession: { points: SegmentPoint[]; base: HTMLCanvasElement | null } | null = null;
  let looked: { version: number; picture: string; segmenter: Segmenter } | null = null;
  const [segmentBusy, setSegmentBusy] = createSignal<string | null>(null);
  let segmentRun = 0;
  const segmentMode = () => toolSettings.mask.mode;
  const lookAtPicture = async () => {
    if (looked && looked.version === version()) return looked;
    // Without Segment Anything, by following the picture's colors.
    const segmenter = (await ctx.ai?.segmenter()) ?? regionSegmenter();
    setSegmentBusy("Looking at the picture...");
    const square = makeCanvas(samSide, samSide);
    const c = square.getContext("2d")!;
    c.drawImage(generation.picture(), 0, 0, samSide, samSide);
    const picture = await segmenter.look(c.getImageData(0, 0, samSide, samSide).data);
    looked = { version: version(), picture, segmenter };
    return looked;
  };
  const endSegment = () => {
    segmentSession = null;
    showMask();
  };
  const segment = async (prompt: { points: SegmentPoint[]; box?: { x0: number; y0: number; x1: number; y1: number } }) => {
    const run = ++segmentRun;
    try {
      const at = await lookAtPicture();
      setSegmentBusy("Finding the object...");
      const sx = samSide / doc.w;
      const sy = samSide / doc.h;
      const likely = await at.segmenter.mask(at.picture, {
        points: prompt.points.map((p) => ({ x: p.x * sx, y: p.y * sy, include: p.include })),
        box: prompt.box ? { x0: prompt.box.x0 * sx, y0: prompt.box.y0 * sy, x1: prompt.box.x1 * sx, y1: prompt.box.y1 * sy } : null,
      });
      if (run !== segmentRun || !segmentSession) return;
      const object = objectMask(likely, doc.w, doc.h);
      const next = makeCanvas(doc.w, doc.h);
      const n = next.getContext("2d")!;
      if (segmentSession.base) n.drawImage(segmentSession.base, 0, 0);
      n.drawImage(object, 0, 0);
      mask = next;
      setHasMask(true);
      showMask();
      maskChanged();
    } catch (e) {
      if (run === segmentRun) props.onError(detailedMessage(e));
    } finally {
      if (run === segmentRun) setSegmentBusy(null);
    }
  };
  const startSegment = () => {
    if (segmentSession) return segmentSession;
    let base: HTMLCanvasElement | null = null;
    if (mask && hasMask()) {
      base = makeCanvas(doc.w, doc.h);
      base.getContext("2d")!.drawImage(mask, 0, 0);
    }
    segmentSession = { points: [], base };
    return segmentSession;
  };
  // Takes back a point: the mask is found again from those left, or is as it was before the object was started.
  const dropPoint = (index: number) => {
    const session = segmentSession;
    if (!session) return;
    session.points.splice(index, 1);
    if (session.points.length) return void segment({ points: session.points });
    segmentRun++;
    setSegmentBusy(null);
    mask = session.base;
    setHasMask(!!session.base);
    showMask();
    maskChanged();
  };
  // Clicking on a point takes it back; elsewhere adds one.
  const segmentClick = (at: Point, include: boolean) => {
    const near = 8 / ratio();
    const hit = segmentSession?.points.findIndex((p) => Math.hypot(p.x - at.x, p.y - at.y) <= near) ?? -1;
    if (hit >= 0) return dropPoint(hit);
    const session = startSegment();
    session.points.push({ ...at, include });
    showMask();
    void segment({ points: session.points });
  };
  const segmentBox = (from: Point, to: Point) => {
    endSegment();
    const session = startSegment();
    const box = { x0: Math.min(from.x, to.x), y0: Math.min(from.y, to.y), x1: Math.max(from.x, to.x), y1: Math.max(from.y, to.y) };
    if (box.x1 - box.x0 < 2 || box.y1 - box.y0 < 2) return;
    void segment({ points: session.points, box });
  };
  const paintMask = (from: Point, to: Point, erase: boolean) => {
    const c = maskCanvas().getContext("2d")!;
    c.globalCompositeOperation = erase ? "destination-out" : "source-over";
    c.strokeStyle = "#ffffff";
    c.lineCap = "round";
    c.lineJoin = "round";
    c.lineWidth = toolSettings.mask.size;
    c.beginPath();
    c.moveTo(from.x, from.y);
    c.lineTo(to.x + 0.01, to.y);
    c.stroke();
    if (!erase) setHasMask(true);
    showMask();
    maskChanged();
  };
  const clearMask = () => {
    segmentSession = null;
    mask = null;
    setHasMask(false);
    showMask();
    maskChanged();
  };
  // The mask the model uses: the painted one, else the selection.
  const generationMask = (): HTMLCanvasElement | null => {
    if (hasMask() && mask) return mask;
    const sel = selection();
    if (!sel) return null;
    const c = makeCanvas(doc.w, doc.h);
    fillSelection(c.getContext("2d")!, sel);
    return c;
  };
  onCleanup(ctx.history.pictured?.(() => (doc.layers.length ? generation.picture() : null)) ?? (() => {}));
  const generation: GenerationHooks = {
    mask: generationMask,
    picture: () => {
      const c = makeCanvas(doc.w, doc.h);
      doc.composite(c.getContext("2d")!, null, true);
      return c;
    },
    place: async (pixels, name, credits) => {
      if (!canEdit()) return;
      await ops.add(await doc.upload(pixels), name, credits);
    },
    placeGroup: async (name, inside, credits) => {
      if (!canEdit()) return;
      const uploaded: { name: string; hash: string }[] = [];
      for (const l of inside) uploaded.push({ name: l.name, hash: await doc.upload(l.pixels) });
      await ops.addGroup(name, uploaded, credits);
    },
    credits: (of) => (of === "layer" ? layerCredits(layer()!) : creditsOf([...layers(), ...project.value.stored])),
    clearMask,
    name: () => props.file.name,
    newPicture: (pixels, name, credits) => props.onNewPicture(pixels, name, credits),
    layer: () => {
      const l = layer();
      const pixels = l && !l.locked && !isObject(l) ? doc.pixels(l.id) : null;
      return l && pixels ? { name: l.name, pixels } : null;
    },
    replaceLayer: async (pixels, label, icon) => {
      const l = layer();
      if (!l || l.locked || isObject(l) || !canEdit()) return;
      record(label, icon, await doc.replace(l.id, pixels, { x: 0, y: 0 }));
    },
  };

  // A color adjustment tried on the layer in use (inside the selection), then put on it.
  const [adjustment, setAdjustment] = createSignal<Adjustment | null>(null);
  const prepareTone = (layerId: number) => {
    const pixels = doc.pixels(layerId);
    if (!pixels) return null;
    const r = selection()?.bounds ?? { x: 0, y: 0, w: doc.w, h: doc.h };
    const data = pixels.getContext("2d")!.getImageData(r.x, r.y, r.w, r.h);
    const finish = (): Preview => {
      const changed = makeCanvas(doc.w, doc.h);
      const c = changed.getContext("2d")!;
      c.drawImage(pixels, 0, 0);
      c.putImageData(data, r.x, r.y);
      return { layerId, buffer: changed, mode: "replace", opacity: 1, alphaLock: false, within: selectedArea() };
    };
    return { data, finish };
  };
  const toned = (transform: (data: ImageData) => void, layerId: number) => {
    const work = prepareTone(layerId);
    if (!work) return null;
    transform(work.data);
    return work.finish();
  };
  const colorAdjust: AdjustHooks = {
    show: setAdjustment,
    layerPixels(id) {
      return prepareTone(id)?.data;
    },
    previewEffect(effect, amount, values) {
      setEffectRequest(effect && { effect, amount, values });
    },
    progress, effectReady,
    async applyEffect() {
      const shown = effectPreview(), request = effectRequest();
      if (!effectReady() || !shown || !request || !editable() || shown.layerId !== layer()?.id) return;
      const region = selection()?.bounds ?? { x: 0, y: 0, w: doc.w, h: doc.h };
      setEffectRequest(undefined);
      record(request.effect.label, "paint-adjust", await commitReplaced(shown, region));
    },
    async filter(effect, amount) {
      if (!editable()) return;
      if (adjustment() || effectRequest()) throw new Error("Apply or reset the preview first.");
      const shown = toned((data) => effect.apply(data, amount), layer()!.id);
      if (!shown) return;
      const region = selection()?.bounds ?? { x: 0, y: 0, w: doc.w, h: doc.h };
      record(effect.label, "paint-adjust", await commitReplaced(shown, region));
    },
    apply: async () => {
      const shown = tone;
      if (!shown || !editable()) return;
      const r = selection()?.bounds ?? { x: 0, y: 0, w: doc.w, h: doc.h };
      const step = commitReplaced(shown, r);
      setAdjustment(null);
      record("Adjust colors", "paint-adjust", await step);
    },
  };

  const tool = () => toolSettings.tool;
  const setTool = (t: Tool) => {
    setToolSettings("tool", t);
    saveToolsSoon();
    showToolTab(t);
  };
  createEffect(() => {
    if (tool() === "mask" && !maskUsed()) setTool("brush");
  });
  createEffect(() => {
    if (tool() !== "mask" || segmentMode() !== "click") untrack(endSegment);
  });
  const slotOf = (t: Tool) => brushSlot(t === "eraser" ? "eraser" : "brush", props.file.pixelArt);
  const slot = () => slotOf(tool());
  const brushOf = (t: Tool) => props.brushes.find((b) => b.key === toolSettings[slotOf(t)].key) ?? props.brushes[0];
  const brush = () => brushOf(tool());
  const brushLike = () => ["brush", "eraser", "mask"].includes(tool()) || isRetouch(tool());
  // Tips load before they are needed, so the first dab isn't late.
  createEffect(() => void Promise.resolve(tipMask(brush())).catch(() => {}));

  const toPixel = (e: PointerEvent | MouseEvent) => {
    const box = stage.getBoundingClientRect();
    const v = view();
    const at = unrotate({ x: e.clientX - box.left, y: e.clientY - box.top });
    return { x: (at.x - v.x) / ratio(), y: (at.y - v.y) / ratio() };
  };
  const pressureOf = (e: PointerEvent) => (e.pointerType === "pen" ? Math.max(0.02, e.pressure) : 1);

  const [cursor, setCursor] = createSignal<{ x: number; y: number } | null>(null);
  const [spaceDown, setSpaceDown] = createSignal(false);
  type Point = { x: number; y: number };
  let gesture: { kind: "pan"; from: Point; view: Viewport } | { kind: "paint"; renderer: StrokeRenderer; buffer: HTMLCanvasElement; last: Point & { pressure: number }; at: Point }
    | { kind: "object"; from: Point; start: PaintObject }
    | { kind: "text-box"; from: Point; to: Point }
    | { kind: "shape"; shape: ShapeKind; from: Point; to: Point; buffer: HTMLCanvasElement; bounds: Region }
    | { kind: "select"; from: Point; lasso: boolean; mode: SelectMode; square: boolean }
    | { kind: "gradient"; from: Point; to: Point | null; buffer: HTMLCanvasElement }
    | { kind: "move"; from: Point; start: Placement }
    | { kind: "scale"; from: Point; start: Placement }
    | { kind: "turn"; from: Point; start: Placement }
    | { kind: "retouch"; tool: RetouchTool; stroke: RetouchStroke | WarpStroke | ToneStroke; layerId: number; shift: Point }
    | { kind: "mask"; last: Point; erase: boolean }
    | { kind: "segment-box"; from: Point } | null = null;
  let buffer: HTMLCanvasElement | null = null;
  // Painting stays inside the selection: a buffer made while there is one is clipped to it. One with soft edges cuts the
  // stroke as it is shown (Preview.within) and put on the layer (commitStroke) instead.
  const freshBuffer = () => {
    const sel = selection();
    if (sel || !buffer || buffer.width !== doc.w || buffer.height !== doc.h) buffer = makeCanvas(doc.w, doc.h);
    else buffer.getContext("2d")!.clearRect(0, 0, doc.w, doc.h);
    if (sel && !sel.soft) buffer.getContext("2d")!.clip(sel.path);
    return buffer;
  };
  const relief = new Map<number, Impasto>();
  const surfaceFor = (id: number, pixels: HTMLCanvasElement) => {
    const existing = relief.get(id);
    const surface = existing?.fits(pixels) ? existing : new Impasto(pixels.width, pixels.height);
    relief.set(id, surface);
    return surface;
  };
  const applyImpasto = async (id: number, area?: Region, stroke?: HTMLCanvasElement, opacity = 1, lock = false) => {
    const pixels = doc.pixels(id);
    if (!pixels) return null;
    const surface = surfaceFor(id, pixels);
    const m = toolSettings.modifiers;
    const change = surface.patch(pixels, area, m.lightAngle, stroke, m.thickness, opacity, lock);
    if (!change) return null;
    change.redo();
    const step = await doc.replace(id, change.patch, change.r).catch((error) => {
      change.undo();
      throw error;
    });
    if (!step) {
      change.undo();
      return null;
    }
    return {
      undo: () => { change.undo(); return step.undo(); },
      redo: () => { change.redo(); return step.redo(); },
    };
  };
  const relight = () => {
    const id = activeLayer();
    if (id === null || !editable()) return;
    applyImpasto(id).then((step) => {
      if (step) record("Relight layer", "paint-impasto", step);
      else props.onError("Paint with Impasto on this layer before relighting it.");
    }, fail);
  };
  const paintStroke = (id: number, stroke: HTMLCanvasElement, region: Region, opacity: number, lock: boolean) =>
    toolSettings.modifiers.impasto && toolSettings.modifiers.thickness
      ? applyImpasto(id, region, stroke, opacity, lock)
      : doc.commit(id, stroke, region, "over", opacity, lock);
  const commitStroke = (layerId: number, stroke: HTMLCanvasElement, region: Region, mode: "over" | "erase", opacity: number, alphaLock: boolean, brush = false) => {
    if (selection()?.soft) keepInside(stroke, selection());
    if (brush) return paintStroke(layerId, stroke, region, opacity, alphaLock);
    return doc.commit(layerId, stroke, region, mode, opacity, alphaLock);
  };
  // Puts a changed copy of a layer on it, only where the preview showed it.
  const commitReplaced = (p: Preview, region: Region) => {
    const before = doc.pixels(p.layerId);
    return doc.replace(p.layerId, crop(p.within && before ? doc.mixed(before, p.buffer, p.within) : p.buffer, region), region);
  };
  const selectedArea = () => {
    const sel = selection();
    return sel && selectionCanvas(sel, doc.w, doc.h);
  };

  const copies = () => symmetryCopies(toolSettings.symmetry, doc.w, doc.h, props.file.pixelArt);
  const wrap = () => (toolSettings.tiled ? { w: doc.w, h: doc.h } : null);
  // In the tiled view, how far the tile under a point is from the picture itself.
  const tileAt = (p: Point): Point => (toolSettings.tiled ? { x: Math.floor(p.x / doc.w) * doc.w, y: Math.floor(p.y / doc.h) * doc.h } : { x: 0, y: 0 });
  const [guide, setGuide] = createSignal<[Point, Point] | null>(null);
  // The end of the string a steadied brush is pulled by.
  const [trailing, setTrailing] = createSignal<Point | null>(null);
  // Clone and heal: where copying starts, then how far from the brush it goes on.
  const [cloneFrom, setCloneFrom] = createSignal<Point | null>(null);
  const [cloneOffset, setCloneOffset] = createSignal<Point | null>(null);
  let warping: ReturnType<typeof setInterval> | undefined;
  onCleanup(() => clearInterval(warping));

  const [selection, setSelection] = createSignal<Selection | null>(null);
  const [draft, setDraft] = createSignal<Point[] | null>(null);
  const selectionSize = createMemo(() => {
    const points = draft();
    if (points && gesture?.kind === "select" && !gesture.lasso) {
      if (points.length < 4) return null;
      const a = points[0]!, b = points[2]!;
      return clampRegion({ x0: a.x, y0: a.y, x1: b.x, y1: b.y }, doc.w, doc.h);
    }
    return selection()?.outlineBounds;
  });
  const [floating, setFloating] = createSignal<Floating | null>(null);
  createEffect(() => {
    void version();
    const a = adjustment();
    const l = layer();
    void selection();
    tone = a && l?.kind === "layer" && !isObject(l) && !changesNothing(a) ? toned((data) => adjustPixels(data.data, a), l.id) : null;
    redraw();
  });

  createEffect(() => {
    void version();
    void selection();
    void layer()?.id;
    setEffectPreview(null);
    setEffectReady(false);
  });
  createEffect(() => {
    const request = effectRequest();
    setProgress(null);
    setEffectReady(false);
    const clear = () => {
      setProgress(null);
      setEffectPreview(null);
      redraw();
    };
    if (!request) return clear();
    void version();
    void selection();
    const l = layer();
    if (!l || l.kind !== "layer" || isObject(l)) return clear();
    const id = l.id;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let steps: Generator<number | void> | undefined;
    const started = performance.now();
    const frame = requestAnimationFrame(() => {
      try {
        const work = prepareTone(id);
        if (!work) return clear();
        steps = request.effect.previewSteps?.(work.data, request.amount, request.values);
        if (!steps) request.effect.apply(work.data, request.amount, request.values);
        const advance = () => {
          try {
            const result = steps?.next();
            if (result && !result.done) {
              if (typeof result.value === "number" && performance.now() - started >= 120) {
                setProgress(Math.min(1, Math.max(0, result.value)));
              }
              timer = setTimeout(advance, 0);
              return;
            }
            setProgress(null);
            setEffectPreview(work.finish());
            setEffectReady(true);
          } catch (error) {
            clear();
            fail(error);
          }
          redraw();
        };
        advance();
      } catch (error) {
        clear();
        fail(error);
      }
    });
    onCleanup(() => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      steps?.return(undefined);
    });
  });

  const editable = () => {
    const l = layer();
    if (!canEdit()) return false;
    if (!l) {
      props.onError("Add a layer to paint on.");
      return false;
    }
    if (l.kind === "group") {
      props.onError(`${l.name} is a group: pick a layer in it to paint on.`);
      return false;
    }
    if (isObject(l)) {
      props.onError(`${l.name} is still ${kindOf(l.object)}: rasterize it to change its pixels.`);
      return false;
    }
    if (doc.isPartial(l.id)) {
      props.onError(`${l.name} hasn't arrived on this device yet. It shows as soon as it does.`);
      return false;
    }
    const held = ownerOf(layers(), l) ?? l;
    if (held.locked || !held.visible) {
      props.onError(held.locked ? `${held.name} is locked.` : `${held.name} is hidden.`);
      return false;
    }
    return true;
  };

  const record = (label: string, icon: string, step: { undo(): Promise<unknown>; redo(): Promise<unknown> } | null) => {
    if (step) ctx.history.push({ label, icon, undo: step.undo, redo: step.redo });
  };
  const fail = (e: unknown) => props.onError(userMessage(e));

  let drying: Preview | null = null;
  let liquid: LiquidStroke | null = null;
  let liquidTimer: ReturnType<typeof setTimeout> | undefined;
  let liquidBounds: Region | null = null;
  let freshPaint = false;
  const [simulating, setSimulating] = createSignal(false);
  const [pendingCount, setPendingCount] = createSignal(0);
  let pendingStroke = Promise.resolve();
  const saveStroke = (pending: ReturnType<typeof paintStroke>, label = "Paint", icon = "paint-brush") => {
    setPendingCount((n) => n + 1);
    pendingStroke = Promise.all([pendingStroke, pending]).then(([, step]) => {
      record(label, icon, step);
    }).catch(fail).finally(() => setPendingCount((n) => n - 1));
  };
  const history = {
    ...ctx.history,
    canUndo: () => simulating() || pendingCount() > 0 || ctx.history.canUndo(),
    undo: () => { finishLiquid(); return pendingStroke.then(ctx.history.undo); },
    redo: () => { finishLiquid(); return pendingStroke.then(ctx.history.redo); },
    goTo: (position: number) => { finishLiquid(); return pendingStroke.then(() => ctx.history.goTo(position)); },
  };
  const finishLiquid = () => {
    if (!drying) return;
    clearTimeout(liquidTimer);
    liquidTimer = undefined;
    const p = drying;
    drying = null;
    setSimulating(false);
    liquid = null;
    if (liquidBounds) {
      if (p.within) {
        const c = p.buffer.getContext("2d")!;
        c.globalCompositeOperation = "destination-in";
        c.drawImage(p.within, 0, 0);
        c.globalCompositeOperation = "source-over";
      }
      saveStroke(paintStroke(p.layerId, p.buffer, liquidBounds, p.opacity, p.alphaLock));
    }
    liquidBounds = null;
    redraw();
  };
  const tickLiquid = () => {
    liquidTimer = undefined;
    if (!liquid) return;
    if (gesture?.kind === "paint" && preview && (freshPaint || toolSettings.modifiers.drip)) {
      const renderer = gesture.renderer;
      const held = toolSettings.modifiers.drip && renderer.dirty.x0 === Infinity;
      if (held) renderer.replenish(gesture.last);
      const region = clampRegion(renderer.dirty, doc.w, doc.h);
      if (region) liquid.add(gesture.buffer, doc.pixels(preview.layerId), region, held ? 0.15 : 1);
      renderer.consumePaint();
      freshPaint = false;
    }
    const result = liquid.advance(props.rotation, !!drying);
    liquidBounds = result?.bounds ?? null;
    if (result?.moving || (gesture?.kind === "paint" && toolSettings.modifiers.drip)) liquidTimer = setTimeout(tickLiquid, 32);
    else if (drying) return finishLiquid();
    redraw();
  };
  const feedLiquid = () => {
    if (!liquid) return;
    freshPaint = true;
    if (liquidTimer === undefined) tickLiquid();
  };
  const pans = (event: PointerEvent) => paintKeymap.find(event) === "pan" ||
    (event.button === 0 && (spaceDown() || tool() === "hand"));
  const beforeInput = (event: Event) => {
    if (!drying) return;
    if (event instanceof PointerEvent && event.target instanceof Node && stage.contains(event.target)) {
      const action = paintKeymap.find(event);
      if (pans(event) || (action && keepsLiquidMoving(action))) return;
      if (!action && event.button === 0 && !event.altKey && tool() === "brush" &&
        activeLayer() === drying.layerId && drying.opacity === toolSettings[slotOf("brush")].opacity) return;
    }
    if (event.target instanceof Element && event.target.closest("[data-paint-rotation], .canvas-zoom-bar, [data-tool=hand]")) return;
    finishLiquid();
  };
  onMount(() => {
    // The graphics card's memory can be taken from a canvas; it comes back empty.
    display.addEventListener("contextrestored", redraw);
    const editor = stage.closest(".paint-editor")!;
    editor.addEventListener("pointerdown", beforeInput, true);
    onCleanup(() => {
      editor.removeEventListener("pointerdown", beforeInput, true);
      finishLiquid();
      clearTimeout(liquidTimer);
    });
  });

  // The picture flattened, saved a little after painting here stops, and when it closes.
  let imageTimer: ReturnType<typeof setTimeout> | undefined;
  let storing = 0;
  const showSaving = () => markSaving(doc.file.id, storing > 0 || imageTimer !== undefined || pendingCount() + doc.unsaved > 0);
  createEffect(() => { version(); showSaving(); });
  const saveImage = async () => {
    if (imageTimer === undefined) return;
    clearTimeout(imageTimer);
    imageTimer = undefined;
    storing++;
    try {
      // A picture with a layer missing would replace the good one.
      if (doc.complete) await setImage(api, doc.file.id, await doc.content.store(await doc.png(true), `${doc.file.name}.png`));
    } finally {
      storing--;
      showSaving();
    }
  };
  doc.onEdit = () => {
    clearTimeout(imageTimer);
    imageTimer = setTimeout(() => void saveImage().catch(fail), imageDelay);
    showSaving();
  };
  // Everything painted until now, at once instead of when painting stops.
  const saveNow = async () => {
    finishLiquid();
    // What was moved is put down.
    await commitFloating();
    // Text and shapes still being edited: saved and left open, or painted when they aren't kept editable.
    const editing = session();
    if (editing && keptEditable(editing)) saveObject();
    else finishObject();
    await saving;
    await pendingStroke;
    await doc.settled();
    await saveImage();
  };
  onCleanup(() => {
    const { id } = doc.file;
    // What was moved is put down, and text and shapes finish saving first (`finishObject` ran just before).
    void commitFloating().then(() => saving).then(() => doc.settled()).then(saveImage).catch(() => {}).finally(() => { doc.close(); markSaving(id, false); });
  });
  const ops = layerOps(ctx, doc, () => props.file.id, layers, () => project.value.stored, layer, pickLayer, fail);

  const pick = (e: PointerEvent | MouseEvent) => {
    const p = toPixel(e);
    const tile = tileAt(p);
    const { around, sampleAll } = toolSettings.picker;
    const only = sampleAll ? undefined : activeLayer() ?? undefined;
    const found = doc.colorAt(Math.floor(p.x - tile.x), Math.floor(p.y - tile.y), only, shows(), around);
    if (found && found.alpha > 0) useColor(found.color);
  };

  // A pen or mouse button bound to an action (the pen's eraser end erases); the plain button uses the tool.
  const onPointerDown = async (e: PointerEvent) => {
    // Clicks for Segment Anything: the right mouse button (or Alt) marks what to leave out.
    if (tool() === "mask" && segmentMode() === "click" && !spaceDown() && e.pointerType !== "pen" && (e.button === 0 || e.button === 2))
      return segmentClick(toPixel(e), e.button === 0 && !e.altKey);
    const action = paintKeymap.find(e);
    const erasing = action === "erase-stroke";
    if (pans(e)) {
      gesture = { kind: "pan", from: { x: e.clientX, y: e.clientY }, view: view() };
      stage.setPointerCapture(e.pointerId);
      return;
    }
    if (action === "pick") return pick(e);
    if (action && !erasing) return run(action);
    const other = historyKeymap.find(e);
    if (other) return void (other === "undo" ? history.undo() : history.redo()).catch(fail);
    if (!erasing && e.button !== 0) return;
    const t: Tool = erasing ? "eraser" : tool();
    if (t === "picker" || (e.altKey && (t === "brush" || t === "fill"))) return pick(e);
    const joining = selection() && (e.shiftKey ? "add" : e.altKey ? "take" : null);
    if (t === "wand") return void selectColor(toPixel(e), joining || toolSettings.select.mode);
    if ((t === "clone" || t === "heal") && e.altKey) {
      setCloneFrom(toPixel(e));
      return void setCloneOffset(null);
    }
    if (t === "select" || t === "lasso") {
      const from = toPixel(e);
      gesture = { kind: "select", from, lasso: t === "lasso", mode: joining || toolSettings.select.mode, square: joining !== "add" };
      setDraft([from]);
      stage.setPointerCapture(e.pointerId);
      return;
    }
    if (t === "mask" && segmentMode() === "click") return segmentClick(toPixel(e), !e.altKey);
    if (t === "mask" && segmentMode() === "box") {
      const from = toPixel(e);
      gesture = { kind: "segment-box", from };
      setDraft(rectPoints(from, from, true));
      stage.setPointerCapture(e.pointerId);
      return;
    }
    if (t === "mask") {
      const from = toPixel(e);
      gesture = { kind: "mask", last: from, erase: toolSettings.mask.erase !== (e.altKey || erasing) };
      paintMask(from, from, gesture.erase);
      stage.setPointerCapture(e.pointerId);
      return;
    }
    if (t === "text") {
      if (session()?.typing) return stopTyping();
      const p = toPixel(e);
      const there = objectAt(p, (o) => o.type === "text");
      if (there) return openObject(there, true);
      finishObject();
      if (!(toolSettings.text.editable ? canEdit() : editable())) return;
      gesture = { kind: "text-box", from: p, to: p };
      stage.setPointerCapture(e.pointerId);
      return;
    }
    if (t === "move" && session()) {
      const p = toPixel(e);
      const other = overObject(session()!.object, p) ? null : objectAt(p);
      if (other) openObject(other, false);
      gesture = { kind: "object", from: p, start: objectNow()! };
      stage.setPointerCapture(e.pointerId);
      return;
    }
    if ((t === "line" || t === "rect" || t === "ellipse") && toolSettings.shape.editable) {
      if (!canEdit()) return;
      finishObject();
      const from = snap(toPixel(e));
      const target = makeCanvas(doc.w, doc.h);
      gesture = { kind: "shape", shape: t, from, to: from, buffer: target, bounds: { x: 0, y: 0, w: 0, h: 0 } };
      preview = { layerId: newLayer, buffer: target, mode: "over", opacity: toolSettings.shape.opacity, alphaLock: false };
      stage.setPointerCapture(e.pointerId);
      return;
    }
    if (!editable()) return;
    const l = layer()!;
    const p = toPixel(e);
    stage.setPointerCapture(e.pointerId);
    if (t === "move") return startMove(e, l.id);
    if (isRetouch(t)) {
      const used = e.altKey && t === "dodge" ? "burn" : e.altKey && t === "burn" ? "dodge" : t;
      const pixels = doc.pixels(l.id);
      if (!pixels) return;
      const shift = tileAt(p);
      const at = { x: p.x - shift.x, y: p.y - shift.y, pressure: pressureOf(e) };
      const { size, strength } = toolSettings[t];
      let stroke: RetouchStroke | WarpStroke | ToneStroke;
      if (used === "warp") stroke = new WarpStroke(pixels, { mode: toolSettings.warpMode, size, strength, smooth: !props.file.pixelArt });
      else if (used === "dodge" || used === "burn" || used === "sharpen") {
        stroke = new ToneStroke(pixels, used, { ...toolSettings.tone, size, strength, detail: toolSettings.sharpenDetail, pressure: e.pointerType === "pen", hard: props.file.pixelArt });
      } else {
        let source: CloneSource | null = null;
        if (t === "clone" || t === "heal") {
          const from = cloneFrom();
          if (!from) return props.onError("Alt-click where to copy from first.");
          const offset = cloneOffset() ?? setCloneOffset({ x: Math.round(from.x - at.x), y: Math.round(from.y - at.y) });
          source = { pixels: toolSettings.cloneAll ? wholePicture() : pixels, dx: offset.x, dy: offset.y };
        }
        const work = makeCanvas(doc.w, doc.h);
        work.getContext("2d")!.drawImage(pixels, 0, 0);
        stroke = new RetouchStroke(work, used, size, strength, e.pointerType === "pen", source, t === "clone" && props.file.pixelArt);
      }
      stroke.add(at);
      if (stroke instanceof WarpStroke) {
        const warp = stroke;
        warping = setInterval(() => {
          warp.hold();
          redraw();
        }, warpEvery);
      }
      gesture = { kind: "retouch", tool: used, stroke, layerId: l.id, shift };
      preview = { layerId: l.id, buffer: stroke.work, mode: "replace", opacity: 1, alphaLock: false, within: selectedArea() };
      return redraw();
    }
    if (t === "gradient") {
      const target = freshBuffer();
      gesture = { kind: "gradient", from: p, to: null, buffer: target };
      preview = { layerId: l.id, buffer: target, mode: "over", opacity: toolSettings.gradient.opacity, alphaLock: l.alphaLock, within: selection()?.soft };
      return;
    }
    if (t === "brush" || t === "eraser") {
      const b = brushOf(t);
      let mask: HTMLCanvasElement | null = null;
      if (!isPixelTip(b.settings)) {
        try {
          mask = await tipMask(b);
        } catch (err) {
          return fail(err);
        }
      }
      const target = freshBuffer();
      const renderer = new StrokeRenderer(target.getContext("2d")!, b, mask, t === "eraser" ? "#000000" : toolSettings.color, toolSettings[slotOf(t)].size,
        copies(), wrap(), t === "brush" ? { ...toolSettings.modifiers } : undefined,
        toolSettings.modifiers.mix && toolSettings.modifiers.drag ? doc.pixels(l.id)?.getContext("2d") : null);
      const point = { ...p, pressure: pressureOf(e) };
      renderer.add(point);
      gesture = { kind: "paint", renderer, buffer: target, last: point, at: p };
      const live = t === "brush" && (toolSettings.modifiers.wet || toolSettings.modifiers.drip);
      const sel = selection();
      const separate = live || (t === "brush" && (toolSettings.modifiers.canvas || toolSettings.modifiers.mix));
      const shown = separate ? drying?.buffer ?? makeCanvas(doc.w, doc.h) : target;
      if (live && drying && liquid) {
        drying = null;
      } else if (live) {
        liquid = new LiquidStroke(shown, { ...toolSettings.modifiers }, sizeNow());
        if (sel && !sel.soft) shown.getContext("2d")!.clip(sel.path);
      }
      preview = { layerId: l.id, buffer: shown, mode: t === "eraser" ? "erase" : "over", opacity: toolSettings[slotOf(t)].opacity, alphaLock: l.alphaLock,
        within: selection()?.soft };
      feedLiquid();
      redraw();
    } else if (t === "line" || t === "rect" || t === "ellipse") {
      const target = freshBuffer();
      gesture = { kind: "shape", shape: t, from: snap(p), to: snap(p), buffer: target, bounds: { x: 0, y: 0, w: 0, h: 0 } };
      preview = { layerId: l.id, buffer: target, mode: "over", opacity: toolSettings.shape.opacity, alphaLock: l.alphaLock, within: selection()?.soft };
    } else if (t === "fill") void bucket(p.x - tileAt(p).x, p.y - tileAt(p).y);
  };
  const wholePicture = () => {
    const c = makeCanvas(doc.w, doc.h);
    doc.composite(c.getContext("2d")!, null, false, shows());
    return c;
  };
  const selectColor = (p: Point, mode: SelectMode) => {
    const tile = tileAt(p);
    const { tolerance, contiguous, sampleAll } = toolSettings.wand;
    const source = sampleAll ? wholePicture() : activeLayer() !== null ? doc.pixels(activeLayer()!) : null;
    const found = source && floodMask(source.getContext("2d")!.getImageData(0, 0, doc.w, doc.h).data, doc.w, doc.h,
      Math.floor(p.x - tile.x), Math.floor(p.y - tile.y), tolerance, contiguous);
    if (found) setSelection((s) => joined(s, selectionFromMask(found.mask, doc.w, doc.h, toolSettings.select.feather), mode, doc.w, doc.h));
  };
  const changeSelection = (next: (s: Selection) => Selection | null) => setSelection((s) => s && next(s));
  // Draws a shape in every place symmetry and the tiled view put it; the part it covers.
  const drawShapes = (c: CanvasRenderingContext2D, shape: ShapeKind, a: Point, b: Point): Region => {
    const { fill, outline, width, corners, twoColors } = toolSettings.shape;
    const pixel = props.file.pixelArt;
    const pad = width + 2;
    const box = { x0: Math.min(a.x, b.x) - pad, y0: Math.min(a.y, b.y) - pad, x1: Math.max(a.x, b.x) + pad, y1: Math.max(a.y, b.y) + pad };
    const places = placements(copies(), box, wrap());
    for (const { matrix } of places) {
      c.save();
      c.transform(...matrix);
      drawShape(c, shape, a, b, { color: toolSettings.color, fill, outline: outline || shape === "line", width, pixel, corners,
        outlineColor: twoColors && fill && shape !== "line" ? toolSettings.secondary : undefined });
      c.restore();
    }
    const x = Math.min(...places.map((q) => q.box.x0));
    const y = Math.min(...places.map((q) => q.box.y0));
    const all = { x, y, w: Math.max(...places.map((q) => q.box.x1)) - x, h: Math.max(...places.map((q) => q.box.y1)) - y };
    if (pixel && places.length > 1) hardenAlpha(c, all);
    return all;
  };

  const snap = (p: { x: number; y: number }) => (props.file.pixelArt ? { x: Math.floor(p.x) + 0.5, y: Math.floor(p.y) + 0.5 } : p);

  const onPointerMove = (e: PointerEvent) => {
    const box = stage.getBoundingClientRect();
    setCursor({ x: e.clientX - box.left, y: e.clientY - box.top });
    const a = adjusting();
    if (a) adjust(a, e.clientX - box.left - a.from.x);
    ctx.cursors.move({ x: toPixel(e).x / props.file.scale, y: toPixel(e).y / props.file.scale });
    const g = gesture;
    if (!g) return;
    const f = floating();
    if (g.kind === "pan") {
      setView({ ...g.view, x: g.view.x + e.clientX - g.from.x, y: g.view.y + e.clientY - g.from.y });
    } else if (g.kind === "select") {
      const to = toPixel(e);
      if (g.lasso) setDraft((points) => [...(points ?? []), to]);
      else setDraft(rectPoints(g.from, e.shiftKey && g.square ? constrain("rect", g.from, to) : to, props.file.pixelArt));
    } else if (g.kind === "gradient") {
      g.to = e.shiftKey ? constrain("line", g.from, toPixel(e)) : toPixel(e);
      setGuide([g.from, g.to]);
      const { kind, clear: fades, dither } = toolSettings.gradient;
      const c = g.buffer.getContext("2d")!;
      c.clearRect(0, 0, doc.w, doc.h);
      drawGradient(c, { kind, from: toolSettings.color, to: fades ? null : toolSettings.secondary, dither: dither && props.file.pixelArt },
        g.from, g.to, selection()?.bounds ?? { x: 0, y: 0, w: doc.w, h: doc.h });
      if (!selection()?.soft) keepInside(g.buffer, selection());
      redraw();
    } else if ((g.kind === "move" || g.kind === "scale" || g.kind === "turn") && f) {
      setFloating({ ...f, place: transformed(g, f, toPixel(e), e.shiftKey) });
      showFloating();
    } else if (g.kind === "object") {
      const p = toPixel(e);
      let [dx, dy] = [p.x - g.from.x, p.y - g.from.y];
      if (e.shiftKey) (Math.abs(dx) > Math.abs(dy) ? (dy = 0) : (dx = 0));
      if (props.file.pixelArt) [dx, dy] = [Math.round(dx), Math.round(dy)];
      changeObject({ ...g.start, x: g.start.x + dx, y: g.start.y + dy });
    } else if (g.kind === "text-box") {
      g.to = toPixel(e);
      setDraft(rectPoints(g.from, g.to, false));
    } else if (g.kind === "segment-box") {
      setDraft(rectPoints(g.from, toPixel(e), true));
    } else if (g.kind === "mask") {
      const to = toPixel(e);
      paintMask(g.last, to, g.erase);
      g.last = to;
    } else if (g.kind === "retouch") {
      const samples = typeof e.getCoalescedEvents === "function" ? e.getCoalescedEvents() : [];
      for (const s of samples.length ? samples : [e]) {
        const p = toPixel(s);
        g.stroke.add({ x: p.x - g.shift.x, y: p.y - g.shift.y, pressure: pressureOf(s) });
      }
      redraw();
    } else if (g.kind === "paint") {
      const samples = typeof e.getCoalescedEvents === "function" ? e.getCoalescedEvents() : [];
      for (const s of samples.length ? samples : [e]) {
        const point = { ...toPixel(s), pressure: pressureOf(s) };
        g.last = point;
        if (!toolSettings.steady) {
          g.renderer.add(point);
          continue;
        }
        const next = pulled(g.at, point, toolSettings.steady / ratio());
        if (next !== g.at) g.renderer.add({ ...next, pressure: point.pressure });
        g.at = next;
        setTrailing(next);
      }
      feedLiquid();
      redraw();
    } else if (g.kind === "shape") {
      const c = g.buffer.getContext("2d")!;
      c.clearRect(0, 0, doc.w, doc.h);
      let to = snap(toPixel(e));
      if (e.shiftKey) to = constrain(g.shape, g.from, to);
      g.to = to;
      g.bounds = drawShapes(c, g.shape, g.from, to);
      redraw();
    }
  };

  const onPointerUp = () => {
    const g = gesture;
    gesture = null;
    clearInterval(warping);
    if (g?.kind === "select") {
      const next = selectionOf([draft() ?? []], doc.w, doc.h, toolSettings.select.feather);
      setDraft(null);
      if (next || g.mode === "new") setSelection((s) => joined(s, next, g.mode, doc.w, doc.h));
      return;
    }
    if (g?.kind === "mask") return;
    if (g?.kind === "object") return saveObject();
    if (g?.kind === "text-box") {
      setDraft(null);
      // A drag sets how wide the lines are; a click lets them be as wide as they get.
      const width = Math.abs(g.to.x - g.from.x) * ratio() > 12 ? Math.abs(g.to.x - g.from.x) : null;
      return startText({ x: width ? Math.min(g.from.x, g.to.x) : g.from.x, y: width ? Math.min(g.from.y, g.to.y) : g.from.y }, width);
    }
    if (g?.kind === "shape" && preview?.layerId === newLayer) {
      const small = Math.hypot(g.to.x - g.from.x, g.to.y - g.from.y) * ratio() < 4;
      if (!small) return addShape(g);
      preview = null;
      const there = objectAt(g.from, (o) => o.type === "shape" && o.shape === g.shape);
      if (there) openObject(there, false);
      return redraw();
    }
    if (g?.kind === "segment-box") {
      const points = draft() ?? [];
      setDraft(null);
      const xs = points.map((p) => p.x);
      const ys = points.map((p) => p.y);
      return segmentBox({ x: Math.min(...xs), y: Math.min(...ys) }, { x: Math.max(...xs), y: Math.max(...ys) });
    }
    if (g?.kind === "retouch" && preview) {
      if (!toolSettings.cloneFollows) setCloneOffset(null);
      const shown = preview;
      preview = null;
      const before = doc.pixels(g.layerId);
      if (before && g.stroke instanceof RetouchStroke) g.stroke.finish(before);
      const region = g.stroke.dirty && clampRegion(g.stroke.dirty, doc.w, doc.h);
      const { label, icon } = tools.find((t) => t.id === g.tool)!;
      if (region) saveStroke(commitReplaced(shown, region), label, icon);
      return redraw();
    }
    if (g?.kind === "gradient" && preview) {
      const p = preview;
      preview = null;
      setGuide(null);
      if (g.to) saveStroke(commitStroke(p.layerId, g.buffer, selection()?.bounds ?? { x: 0, y: 0, w: doc.w, h: doc.h }, "over", p.opacity, p.alphaLock), "Gradient", "paint-gradient");
      buffer = null;
      return redraw();
    }
    if (!g || g.kind === "retouch" || g.kind === "gradient" || g.kind === "pan" || g.kind === "move" || g.kind === "scale" || g.kind === "turn" || !preview) return;
    const p = preview;
    preview = null;
    if (g.kind === "paint") {
      if (toolSettings.steady) g.renderer.add(g.last);
      setTrailing(null);
      g.renderer.finish(g.last);
      const d = g.renderer.dirty;
      const region = clampRegion(d, doc.w, doc.h);
      if (liquid) {
        if (region) liquid.add(g.buffer, doc.pixels(p.layerId), region);
        freshPaint = false;
        drying = p;
        setSimulating(true);
        buffer = null;
        clearTimeout(liquidTimer);
        return tickLiquid();
      }
      if (!region) return redraw();
      const erase = p.mode === "erase";
      if (!erase) modifyStroke(g.buffer, doc.pixels(p.layerId), region, toolSettings.modifiers);
      saveStroke(commitStroke(p.layerId, g.buffer, region, erase ? "erase" : "over", p.opacity, p.alphaLock, !erase), erase ? "Erase" : "Paint", erase ? "paint-eraser" : "paint-brush");
      buffer = null;
    } else if (g.kind === "shape") {
      saveStroke(commitStroke(p.layerId, g.buffer, g.bounds, "over", p.opacity, p.alphaLock), `Draw ${g.shape}`, `design-${g.shape}`);
      buffer = null;
    }
    redraw();
  };

  // Moving: the first drag lifts the selection (or the whole layer); it floats until put down (Enter, another tool or
  // a click outside), so scaling and turning it again doesn't blur it more each time.
  let floatBuffer: HTMLCanvasElement | null = null;
  let liftedSelection: Selection | null = null;
  const showFloating = () => {
    const f = floating();
    if (f && floatBuffer) drawFloating(f, floatBuffer, !props.file.pixelArt);
    redraw();
  };
  const toScreen = (p: Point) => ({ x: view().x + p.x * ratio(), y: view().y + p.y * ratio() });
  const turnHandle = (f: Floating) => {
    const [a, b] = corners(f).map(toScreen);
    const all = corners(f).map(toScreen);
    const center = { x: all.reduce((n, p) => n + p.x, 0) / 4, y: all.reduce((n, p) => n + p.y, 0) / 4 };
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const length = Math.hypot(mid.x - center.x, mid.y - center.y) || 1;
    return { x: mid.x + ((mid.x - center.x) / length) * turnOffset, y: mid.y + ((mid.y - center.y) / length) * turnOffset };
  };
  const startMove = (e: PointerEvent, layerId: number) => {
    const box = stage.getBoundingClientRect();
    const screen = unrotate({ x: e.clientX - box.left, y: e.clientY - box.top });
    const p = toPixel(e);
    const f = floating();
    const near = (a: Point) => Math.hypot(a.x - screen.x, a.y - screen.y) <= handleReach;
    if (f) {
      const start = { ...f.place };
      if (near(turnHandle(f))) gesture = { kind: "turn", from: p, start };
      else if (corners(f).map(toScreen).some(near)) gesture = { kind: "scale", from: p, start };
      else if (inside(corners(f), p)) gesture = { kind: "move", from: p, start };
      else void commitFloating().catch(fail);
      return;
    }
    const lifted = float(layerId);
    if (lifted) gesture = { kind: "move", from: p, start: lifted.place };
  };
  const float = (layerId: number) => {
    const pixels = doc.pixels(layerId);
    const lifted = pixels && lift(layerId, pixels, selection());
    if (!lifted) {
      props.onError("There is nothing on this layer to move.");
      return null;
    }
    liftedSelection = selection();
    floatBuffer = makeCanvas(doc.w, doc.h);
    setFloating(lifted);
    setSelection(null);
    preview = { layerId, buffer: floatBuffer, mode: "replace", opacity: 1, alphaLock: false };
    showFloating();
    return lifted;
  };
  const transformed = (g: { kind: "move" | "scale" | "turn"; from: Point; start: Placement }, f: Floating, p: Point, shift: boolean): Placement => {
    const s = g.start;
    if (g.kind === "move") {
      let dx = p.x - g.from.x;
      let dy = p.y - g.from.y;
      if (shift) (Math.abs(dx) > Math.abs(dy) ? (dy = 0) : (dx = 0));
      if (props.file.pixelArt) [dx, dy] = [Math.round(dx), Math.round(dy)];
      return { ...s, dx: s.dx + dx, dy: s.dy + dy };
    }
    const center = { x: f.origin.x + f.origin.w / 2 + s.dx, y: f.origin.y + f.origin.h / 2 + s.dy };
    if (g.kind === "turn") {
      let angle = s.angle + Math.atan2(p.y - center.y, p.x - center.x) - Math.atan2(g.from.y - center.y, g.from.x - center.x);
      if (shift) angle = Math.round(angle / turnStep) * turnStep;
      return { ...s, angle };
    }
    // Corners scale about the center, measured along the turned sides.
    const local = (q: Point) => {
      const x = q.x - center.x;
      const y = q.y - center.y;
      return { x: x * Math.cos(-s.angle) - y * Math.sin(-s.angle), y: x * Math.sin(-s.angle) + y * Math.cos(-s.angle) };
    };
    const a = local(g.from);
    const b = local(p);
    if (shift) {
      const k = Math.hypot(b.x, b.y) / (Math.hypot(a.x, a.y) || 1);
      return { ...s, sx: s.sx * k, sy: s.sy * k };
    }
    return { ...s, sx: Math.abs(a.x) > 0.5 ? s.sx * (b.x / a.x) : s.sx, sy: Math.abs(a.y) > 0.5 ? s.sy * (b.y / a.y) : s.sy };
  };
  const commitFloating = async () => {
    const f = floating();
    const out = floatBuffer;
    if (!f || !out) return;
    setFloating(null);
    preview = null;
    const moved = JSON.stringify(f.place) !== JSON.stringify({ dx: 0, dy: 0, sx: 1, sy: 1, angle: 0 });
    setSelection(liftedSelection ? selectionOf(f.loops.map((points) => points.map((q) => placed(f, q))), doc.w, doc.h, f.feather) : null);
    redraw();
    const region = moved ? changedRegion(f, doc.w, doc.h) : null;
    if (region) record("Move", "paint-move", await doc.replace(f.layerId, crop(out, region), region));
  };
  const refocus = keepFocus(ctx.history, () => stage.closest<HTMLElement>(".paint-editor"));
  const cancelFloating = () => {
    if (!floating()) return;
    refocus();
    setFloating(null);
    preview = null;
    setSelection(liftedSelection);
    redraw();
  };
  createEffect(on([tool, activeLayer], () => {
    void commitFloating().catch(fail);
  }, { defer: true }));

  // The text or shape being edited: the layer in use when it is one and the tool can edit it, or a new text. How it looks
  // is in the tool settings meanwhile, so the panel changes it.
  interface ObjectSession {
    key: number;
    // null until a new one is saved on a layer of its own (or painted on the layer in use, when it isn't kept editable).
    layerId: number | null;
    object: PaintObject;
    // Last saved, and as last seen in the layer's row.
    saved: string;
    row: string;
    typing: boolean;
  }
  const [session, setSession] = createSignal<ObjectSession | null>(null);
  let sessions = 0;
  const withSettings = (o: PaintObject): PaintObject => {
    if (o.type === "picture") return o;
    if (o.type === "text") {
      const { editable: _, ...style } = toolSettings.text;
      return { ...o, color: toolSettings.color, style: { ...style } };
    }
    const { editable: _, ...style } = toolSettings.shape;
    return { ...o, color: toolSettings.color, second: toolSettings.secondary, style: { ...style } };
  };
  const useSettingsOf = (o: PaintObject) => {
    if (o.type === "picture") return;
    setToolSettings({ color: o.color, ...(o.type === "shape" ? { secondary: o.second } : {}) });
    if (o.type === "text") setToolSettings("text", o.style);
    else setToolSettings("shape", o.style);
    saveToolsSoon();
  };
  const objectNow = () => {
    const s = session();
    return s && withSettings(s.object);
  };
  const fits = (o: PaintObject, t = tool()) => t === "move" || (o.type === "text" ? t === "text" : o.type === "shape" && t === o.shape);
  const changeObject = (o: PaintObject) => batch(() => {
    useSettingsOf(o);
    setSession((s) => s && { ...s, object: o });
  });
  const blank = (o: PaintObject) => o.type === "text" && !o.text.trim();
  // The files of placed pictures, by the content they show, once they are read.
  const [art, setArt] = createSignal<ReadonlyMap<string, HTMLCanvasElement>>(new Map());
  const reading = new Map<string, Promise<HTMLCanvasElement>>();
  const readArt = (url: string): Promise<HTMLCanvasElement> => {
    const known = reading.get(url);
    if (known) return known;
    const read = filesContent(ctx.files).read(url).then(async (blob) => {
      if (!blob) throw new Error("That picture hasn't synced to this device yet.");
      const canvas = await readPicture(new File([blob], "The file", { type: blob.type }));
      setArt((all) => new Map(all).set(url, canvas));
      return canvas;
    });
    reading.set(url, read);
    read.catch(() => reading.delete(url));
    return read;
  };
  const pictureOf = (l: Layer) => {
    const o = isObject(l) ? parseObject(l.object) : null;
    return o?.type === "picture" ? o : null;
  };
  const editsObject = (l: Layer | null) => {
    const o = l && isObject(l) && !l.locked && l.visible && canEdit() ? parseObject(l.object) : null;
    if (o?.type !== "picture" || art().has(o.url)) return o;
    void readArt(o.url).catch(() => {});
    return null;
  };

  const overObject = (o: PaintObject, p: Point) => {
    const size = sizeOf(o);
    const at = toBox(o, size, p);
    const spare = 6 / ratio();
    return at.x >= -spare && at.y >= -spare && at.x <= size.w + spare && at.y <= size.h + spare;
  };
  // The topmost text or shape under a point that can be edited.
  const objectAt = (p: Point, wanted: (o: PaintObject) => boolean = () => true) => {
    const hiddenIn = (l: Layer): boolean => !l.visible || (l.parentId !== null && layers().some((g) => g.id === l.parentId && hiddenIn(g)));
    for (const l of [...layers()].reverse()) {
      const o = hiddenIn(l) ? null : editsObject(l);
      if (o && wanted(o) && overObject(o, p)) return l;
    }
    return null;
  };
  const openObject = (l: Layer, typing: boolean) => {
    const o = editsObject(l);
    if (!o) return;
    batch(() => {
      if (!fits(o) || typing) setTool(o.type === "text" ? "text" : o.type === "shape" ? o.shape : "move");
      setActiveLayer(l.id);
    });
    if (session()?.layerId !== l.id) loadObject(l, o);
    if (typing && o.type === "text") setSession((s) => s && { ...s, typing: true });
  };
  const loadObject = (l: Layer, o: PaintObject) => batch(() => {
    useSettingsOf(o);
    setSession({ key: ++sessions, layerId: l.id, object: o, saved: JSON.stringify(withSettings(o)), row: l.object, typing: false });
  });
  createEffect(on([tool, () => layer()?.id, () => layer()?.object, () => layer()?.raster, () => layer()?.locked, () => layer()?.visible, art], () => {
    const l = layer();
    const s = session();
    const o = editsObject(l);
    if (s && s.layerId === null && fits(s.object)) return;
    if (s && l && o && s.layerId === l.id && fits(s.object)) {
      if (l.object === s.row) return;
      if (l.object !== s.saved) return loadObject(l, o);
      s.row = l.object;
      return;
    }
    finishObject();
    if (l && o && fits(o)) loadObject(l, o);
  }));

  // Shown from its settings until they are saved and the layer has caught up.
  let objectPreview: Preview | null = null;
  let objectFrame = 0;
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  const hideObject = () => {
    cancelAnimationFrame(objectFrame);
    if (preview === objectPreview) preview = null;
    objectPreview = null;
    redraw();
  };
  const drawn = (o: PaintObject, solid = false) => drawObject(o, doc.w, doc.h, props.file.pixelArt, solid, o.type === "picture" ? untrack(art).get(o.url) : undefined);
  const keptEditable = (s: ObjectSession) => s.layerId !== null || s.object.type === "picture" || (s.object.type === "text" ? toolSettings.text.editable : toolSettings.shape.editable);
  createEffect(() => {
    const s = session();
    const o = objectNow();
    const json = o && JSON.stringify(o);
    const keep = s && keptEditable(s);
    void version();
    cancelAnimationFrame(objectFrame);
    clearTimeout(saveTimer);
    if (!s || !o) return;
    if (json === s.saved) {
      if (s.layerId !== null && doc.pixels(s.layerId)) hideObject();
      return;
    }
    objectFrame = requestAnimationFrame(() => {
      if (gesture && gesture.kind !== "object") return;
      const buffer = drawn(o)?.canvas ?? makeCanvas(doc.w, doc.h);
      if (!keep) keepInside(buffer, selection());
      const on = s.layerId ?? (keep ? newLayer : activeLayer() ?? newLayer);
      preview = objectPreview = { layerId: on, buffer, mode: s.layerId === null ? "over" : "replace", opacity: 1, alphaLock: !keep && !!layer()?.alphaLock };
      redraw();
    });
    if (keep && !s.typing) saveTimer = setTimeout(() => gesture?.kind !== "object" && saveObject(), 700);
  });
  onCleanup(() => {
    cancelAnimationFrame(objectFrame);
    finishObject();
  });

  // Saves one at a time, so a new layer is there before changes to it.
  let saving: Promise<unknown> = Promise.resolve();
  const made = new Map<number, number>();
  const saveObject = () => {
    const s = session();
    const o = objectNow();
    clearTimeout(saveTimer);
    if (!s || !o || blank(o) || !keptEditable(s)) return;
    const json = JSON.stringify(o);
    if (json === s.saved) return;
    const pixels = drawn(o)?.canvas ?? makeCanvas(doc.w, doc.h);
    const before = s.saved;
    setSession({ ...s, object: o, saved: json });
    saving = saving.then(async () => {
      const id = s.layerId ?? made.get(s.key);
      if (id === undefined) {
        return ops.addObject(json, pixels, nameOf(o), (newId) => {
          made.set(s.key, newId);
          setSession((now) => (now?.key === s.key ? { ...now, layerId: newId, row: json } : now));
        });
      }
      const l = layers().find((x) => x.id === id);
      const was = parseObject(before);
      const oldName = was && nameOf(was);
      await ops.setObject({ id, object: before }, json, pixels, `Edit ${nameOf(o)}`, l && oldName === l.name && oldName !== nameOf(o) ? [oldName, nameOf(o)] : undefined);
    }).catch(fail);
  };
  // Ends editing: saved, or painted on the layer in use when it isn't kept editable. Text left empty goes.
  const finishObject = () => {
    const s = untrack(session);
    if (!s) return;
    const o = untrack(objectNow)!;
    if (blank(o)) {
      if (s.layerId !== null && parseObject(s.saved)) void removeLayers(api, [s.layerId]).then(() => {
        doc.onEdit?.();
        record("Delete text", "delete", { undo: () => removeLayers(api, [s.layerId!], false), redo: () => removeLayers(api, [s.layerId!]) });
      }, fail);
    } else if (untrack(() => keptEditable(s))) untrack(saveObject);
    else {
      const l = untrack(layer);
      const art = l && untrack(editable) ? drawn(o, true) : null;
      if (l && art) {
        const inside = untrack(selection);
        if (inside) keepInside(art.canvas, inside);
        doc.commit(l.id, art.canvas, art.bounds, "over", o.type === "picture" ? 1 : o.style.opacity, l.alphaLock).then((step) => record("Text", "design-text", step), fail);
      }
    }
    setSession(null);
    hideObject();
  };
  const startText = (at: Point, width: number | null) => {
    const place = props.file.pixelArt ? { x: Math.round(at.x), y: Math.round(at.y) } : at;
    const object = withSettings({ type: "text", text: "", width, ...place, angle: 0, flipX: false, flipY: false, color: "", style: toolSettings.text });
    setSession({ key: ++sessions, layerId: null, object, saved: "", row: "", typing: true });
  };
  const stopTyping = () => {
    const s = session();
    if (!s?.typing) return;
    if (blank(s.object) || !keptEditable(s)) return finishObject();
    saveObject();
    setSession((now) => now && { ...now, typing: false });
  };
  const cancelTyping = () => {
    const s = session();
    const l = s && layers().find((x) => x.id === s.layerId);
    const o = l && editsObject(l);
    if (l && o) return loadObject(l, o);
    setSession(null);
    hideObject();
  };
  const addShape = (g: { shape: ShapeKind; from: Point; to: Point }) => {
    const { editable: _, ...style } = toolSettings.shape;
    const object: ShapeObject = {
      type: "shape", ...shapeFrom(g.shape, g.from, g.to), color: toolSettings.color, second: toolSettings.secondary, style,
      ...(toolSettings.symmetry.on ? { copies: copies() } : {}), ...(toolSettings.tiled ? { tiled: true } : {}),
    };
    setSession({ key: ++sessions, layerId: null, object, saved: "", row: "", typing: false });
    saveObject();
  };

  const placePicture = async (channelId: number, picked: SourceItem, at: Point = { x: doc.w / 2, y: doc.h / 2 }) => {
    const item = await props.sources.ready(channelId, picked);
    const pixels = await readArt(item.url);
    await commitFloating();
    finishObject();
    setSelection(null);
    setTool("move");
    const object = placedPicture({ name: item.name.replace(/\.[^.]+$/, ""), url: item.url, link: { channelId, itemId: item.id, locked: false } },
      { w: pixels.width, h: pixels.height }, { w: doc.w, h: doc.h }, at);
    setSession({ key: ++sessions, layerId: null, object, saved: "", row: "", typing: false });
    saveObject();
  };
  const placedLayers = createMemo(() => layers().flatMap((l) => {
    const o = pictureOf(l);
    return o ? [{ id: l.id, url: o.url, link: o.link, layer: l, object: o }] : [];
  }));
  createEffect(() => props.onLinks(placedLayers().flatMap((p) => p.link ?? [])));
  onCleanup(() => props.onLinks([]));
  followSources({
    sources: props.sources, saved: () => placedLayers().filter((p) => !p.layer.locked), canEdit,
    async save({ id, url, object }, item) {
      const [was, is] = await Promise.all([readArt(url), readArt(item.url)]);
      const next = withVersion(object, item.url, { w: was.width, h: was.height }, { w: is.width, h: is.height });
      // Changed meanwhile: the change is followed instead.
      if (layers().find((l) => l.id === id)?.object !== JSON.stringify(object)) return;
      await doc.setPixels(id, drawn(next)?.canvas ?? makeCanvas(doc.w, doc.h), { object: JSON.stringify(next) });
    },
  });
  const dropPicture = async (data: DataTransfer, at: Point) => {
    const source = draggedSource(data);
    if (source) {
      const item = props.sources.itemsOf(source.channelId)?.get(source.itemId);
      return item && placePicture(source.channelId, item, at);
    }
    const to = props.sources.target();
    for (const file of [...data.files].filter((f) => isImageFile({ name: f.name, mime: f.type }))) {
      if (!to) {
        const name = file.name.replace(/\.[^.]+$/, "");
        await pasteLayer(await readPicture(file), name, [{ title: name }]);
      }
      else {
        const item = await ctx.sources!.add(to.id, file);
        if (item) await placePicture(to.id, item, at);
      }
    }
  };

  const moveObject = (e: PointerEvent) => {
    const start = objectNow();
    if (!start || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    follow(e, (p, from) => changeObject({ ...start, x: start.x + p.x - from.x, y: start.y + p.y - from.y }), saveUnlessTyping);
  };
  const resizeObject = (e: PointerEvent, handle: Point) => {
    const start = objectNow();
    if (!start || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const size = sizeOf(start);
    follow(e, (p, _from, m) => {
      const at = toBox(start, size, p);
      changeObject(resizedBy(start, handle, props.file.pixelArt && start.angle === 0 ? { x: Math.round(at.x), y: Math.round(at.y) } : at, m.shiftKey !== (start.type === "picture")));
    }, saveUnlessTyping);
  };
  const turnObject = (e: PointerEvent) => {
    const start = objectNow();
    if (!start || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const size = sizeOf(start);
    const c = { x: start.x + size.w / 2, y: start.y + size.h / 2 };
    follow(e, (p, from, m) => {
      const angle = start.angle + Math.atan2(p.y - c.y, p.x - c.x) - Math.atan2(from.y - c.y, from.x - c.x);
      changeObject({ ...start, angle: m.shiftKey ? Math.round(angle / turnStep) * turnStep : angle });
    }, saveUnlessTyping);
  };
  const saveUnlessTyping = () => {
    if (!session()?.typing) saveObject();
  };
  // The box on screen, with its handles.
  const objectBox = createMemo(() => {
    const o = objectNow();
    if (!o) return null;
    const size = sizeOf(o);
    const m = matrixOf(o, size);
    const at = (x: number, y: number) => toScreen(through(m, { x: x * size.w, y: y * size.h }));
    const all = [[-1, -1], [1, -1], [1, 1], [-1, 1], [-1, 0], [1, 0], ...(o.type === "text" ? [] : [[0, -1], [0, 1]])].map(([x, y]) => ({ x: x!, y: y! }));
    const line = o.type === "shape" && o.shape === "line";
    const [middle, top] = [at(0.5, 0.5), at(0.5, 0)];
    const length = Math.hypot(top.x - middle.x, top.y - middle.y);
    const up = length > 1 ? { x: (top.x - middle.x) / length, y: (top.y - middle.y) / length } : { x: Math.sin(o.angle), y: -Math.cos(o.angle) };
    return {
      corners: boxCorners(o, size).map(toScreen), top, turn: { x: top.x + up.x * turnOffset, y: top.y + up.y * turnOffset },
      handles: all.filter((h) => !line || (h.x === h.y && h.x !== 0)).map((h) => ({ handle: h, at: at((h.x + 1) / 2, (h.y + 1) / 2) })),
    };
  });
  // The field text is typed in lies over the text, in the picture's pixels.
  const typingPlace = () => {
    const o = objectNow();
    if (o?.type !== "text") return {};
    const size = sizeOf(o);
    const [a, b, c, d, e, f] = matrixOf(o, size);
    const k = ratio();
    return {
      transform: `matrix(${a * k}, ${b * k}, ${c * k}, ${d * k}, ${view().x + e * k}, ${view().y + f * k})`,
      width: o.width === null ? `${size.w + o.style.size}px` : `${size.w}px`, height: `${size.h}px`, "white-space": o.width === null ? "pre" : "pre-wrap",
    } as const;
  };
  // Calls `move` with where the pointer is and where it started, in the picture's pixels, until it is let go.
  const follow = (e: PointerEvent, move: (p: Point, from: Point, e: PointerEvent) => void, done?: () => void) => {
    const el = e.currentTarget as Element;
    const from = toPixel(e);
    const stop = new AbortController();
    el.setPointerCapture(e.pointerId);
    el.addEventListener("pointermove", (m) => move(toPixel(m as PointerEvent), from, m as PointerEvent), { signal: stop.signal });
    for (const end of ["pointerup", "pointercancel"]) el.addEventListener(end, () => {
      stop.abort();
      done?.();
    }, { signal: stop.signal });
  };

  const bucket = async (px: number, py: number) => {
    const l = layer()!;
    const x = Math.floor(px);
    const y = Math.floor(py);
    let source: HTMLCanvasElement | null;
    if (toolSettings.fill.sampleAll) source = wholePicture();
    else source = doc.pixels(l.id);
    if (!source) return;
    const data = source.getContext("2d")!.getImageData(0, 0, doc.w, doc.h).data;
    const found = floodMask(data, doc.w, doc.h, x, y, toolSettings.fill.tolerance, toolSettings.fill.contiguous);
    if (!found) return;
    const grow = toolSettings.fill.grow;
    const area = grow ? growMask(found.mask, doc.w, doc.h, grow) : found.mask;
    const target = freshBuffer();
    const tctx = target.getContext("2d")!;
    const b = clampRegion({ x: found.bounds.x - grow, y: found.bounds.y - grow, w: found.bounds.w + grow * 2, h: found.bounds.h + grow * 2 }, doc.w, doc.h)!;
    const img = tctx.createImageData(b.w, b.h);
    const n = parseInt(toolSettings.color.slice(1), 16);
    for (let yy = 0; yy < b.h; yy++) for (let xx = 0; xx < b.w; xx++) {
      if (!area[(b.y + yy) * doc.w + b.x + xx]) continue;
      const i = (yy * b.w + xx) * 4;
      img.data[i] = (n >> 16) & 255;
      img.data[i + 1] = (n >> 8) & 255;
      img.data[i + 2] = n & 255;
      img.data[i + 3] = 255;
    }
    tctx.putImageData(img, b.x, b.y);
    keepInside(target, selection());
    try {
      saveStroke(doc.commit(l.id, target, b, "over", toolSettings.fill.opacity, l.alphaLock), "Fill", "paint-bucket");
    } catch (e) {
      fail(e);
    }
    buffer = null;
  };

  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const box = stage.getBoundingClientRect();
    if (e.ctrlKey || e.metaKey) {
      setView((v) => zoomAt(v, { x: e.clientX - box.left, y: e.clientY - box.top }, v.zoom * wheelZoom(e)));
    } else {
      const dx = wheelPixels(e, e.shiftKey ? e.deltaY : e.deltaX), dy = e.shiftKey ? 0 : wheelPixels(e, e.deltaY);
      setView((v) => ({ ...v, x: v.x - dx, y: v.y - dy }));
    }
  };

  // The size and opacity (strength for smudge and blur) of the brush-like tool in use.
  const retouching = () => isRetouch(tool());
  const sizeNow = () => (tool() === "mask" ? toolSettings.mask.size : retouching() ? toolSettings[tool() as RetouchTool].size : toolSettings[slot()].size);
  const setSize = (v: number) => (tool() === "mask"
    ? setToolSettings("mask", "size", Math.min(maxBrush, Math.max(1, v)))
    : setToolSettings(retouching() ? tool() as RetouchTool : slot(), "size", Math.min(maxBrush, Math.max(1, v))));
  const amountNow = () => (retouching() ? toolSettings[tool() as RetouchTool].strength : toolSettings[slot()].opacity);
  const setAmount = (v: number) => {
    const value = Math.min(1, Math.max(0.01, v));
    if (retouching()) setToolSettings(tool() as RetouchTool, "strength", value);
    else setToolSettings(slot(), "opacity", value);
  };
  const changeSize = (factor: number) => {
    setSize(props.file.pixelArt && !retouching() ? sizeNow() + (factor > 1 ? 1 : -1) : Math.round(sizeNow() * factor));
    saveToolsSoon();
  };

  // Holding the size or opacity key and moving the pointer sideways changes it, measured from where the key went down.
  const [adjusting, setAdjusting] = createSignal<{ kind: "size" | "opacity"; from: { x: number; y: number }; start: number } | null>(null);
  const adjust = (a: NonNullable<ReturnType<typeof adjusting>>, dx: number) => {
    if (a.kind === "opacity") setAmount(a.start + dx / 300);
    else if (props.file.pixelArt && !retouching()) setSize(Math.round(a.start + dx / 12));
    else setSize(Math.round(a.start * 2 ** (dx / 120)));
  };
  const startAdjust = (kind: "size" | "opacity") => {
    const at = cursor();
    if (!at || adjusting()) return;
    if (!brushLike()) setTool("brush");
    setAdjusting({ kind, from: at, start: kind === "size" ? sizeNow() : amountNow() });
  };
  const endAdjust = () => {
    if (!adjusting()) return;
    setAdjusting(null);
    saveToolsSoon();
  };

  // Clears what is selected, or the whole layer.
  const clear = async () => {
    const sel = selection();
    const l = layer();
    if (!sel || (l && isObject(l))) return ops.clear();
    if (!l || !editable()) return;
    const target = freshBuffer();
    fillSelection(target.getContext("2d")!, sel);
    record("Clear", "delete", await doc.commit(l.id, target, sel.bounds, "erase", 1, false));
  };

  // What is selected on the layer (or the moved pixels, or the whole layer), to the clipboard as PNG.
  const copy = async () => {
    const f = floating();
    const l = layer();
    const pixels = f ? null : l && doc.pixels(l.id);
    const source = f ? f.source : pixels && lift(l!.id, pixels, selection())?.source;
    if (!source) return props.onError("There is nothing on this layer to copy.");
    if (l) rememberCopy(source, layerCredits(l));
    const png = await new Promise<Blob | null>((done) => source.toBlob(done, "image/png"));
    if (!png || !await writeClipboardImage(png)) props.onError("The clipboard refused the picture. Click in the picture and try again.");
  };

  const pasteLayer = async (image: CanvasImageSource & { width: number; height: number }, name = "Pasted", credits = pastedCredits(image)) => {
    const scale = Math.min(1, doc.w / image.width, doc.h / image.height);
    const w = Math.max(1, Math.round(image.width * scale));
    const h = Math.max(1, Math.round(image.height * scale));
    const full = makeCanvas(doc.w, doc.h);
    const c = full.getContext("2d")!;
    c.imageSmoothingEnabled = !props.file.pixelArt;
    c.drawImage(image, Math.round((doc.w - w) / 2), Math.round((doc.h - h) / 2), w, h);
    await commitFloating();
    await ops.add(await doc.upload(full), name, credits);
    setSelection(null);
    setTool("move");
  };


  const run = (action: string) => {
    if (!keepsLiquidMoving(action)) finishLiquid();
    const can = canEdit();
    if (action.startsWith("tool-")) return setTool(action.slice(5) as Tool);
    switch (action) {
      case "scale-brush": return startAdjust("size");
      case "fade-brush": return startAdjust("opacity");
      case "smaller": return changeSize(1 / 1.2);
      case "bigger": return changeSize(1.2);
      case "swap-colors": return swapColors();
      case "default-colors":
        setToolSettings({ color: "#000000", secondary: "#ffffff" });
        return saveToolsSoon();
      case "new-layer": return can && void ops.add().catch(fail);
      case "layer-above": return ops.select(1);
      case "layer-below": return ops.select(-1);
      case "merge-down": return can && void ops.mergeDown().catch(fail);
      case "rename": return can && activeLayer() !== null && setRenamingLayer(activeLayer());
      case "clear-layer": return can && void clear().catch(fail);
      case "copy": return void copy().catch(fail);
      case "select-all": return setSelection(selectionOf([rectPoints({ x: 0, y: 0 }, { x: doc.w, y: doc.h }, true)], doc.w, doc.h, toolSettings.select.feather));
      case "invert-selection": return changeSelection((s) => inverted(s, doc.w, doc.h));
      case "symmetry":
        if (!toolSettings.symmetry.on) showToolTab(tool());
        setToolSettings("symmetry", "on", !toolSettings.symmetry.on);
        return saveToolsSoon();
      case "tiled":
        setToolSettings("tiled", !toolSettings.tiled);
        return saveToolsSoon();
      case "onion": return video.set({ onion: !video.settings.onion });
      case "group": return can && void ops.group().catch(fail);
      case "clip": {
        const l = ownerOf(layers(), layer());
        return can && l && ops.change(l, { clip: !l.clip }, l.clip ? "Stop clipping" : "Clip to the layer below");
      }
      case "deselect":
        if (segmentSession) {
          segmentRun++;
          mask = segmentSession.base;
          setHasMask(!!mask);
          maskChanged();
          return endSegment();
        }
        return floating() ? cancelFloating() : setSelection(null);
      case "apply": return segmentSession ? endSegment() : void commitFloating().catch(fail);
      case "zoom-in": return zoomBy(1.25);
      case "zoom-out": return zoomBy(1 / 1.25);
      case "actual-size": return actualSize();
      case "fit": return fit();
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement).closest("input, textarea, [contenteditable]")) return;
    const undo = historyKeymap.find(e);
    if (undo) {
      finishLiquid();
      e.preventDefault();
      if (undo === "undo" && session() && JSON.stringify(objectNow()) !== session()!.saved) return cancelTyping();
      if (floating()) return cancelFloating();
      if (undo === "undo" && segmentSession?.points.length) return dropPoint(segmentSession.points.length - 1);
      return void (undo === "undo" ? history.undo() : history.redo()).catch(fail);
    }
    const action = renameKeymap.is(e, "rename") ? "rename" : paintKeymap.find(e);
    if (!action && (e.ctrlKey || e.metaKey) && !["Control", "Meta", "Shift", "Alt", "+", "=", "-", "0"].includes(e.key)) finishLiquid();
    if (!action || (action === "copy" && hasTextSelection())) return;
    e.preventDefault();
    if (action === "pan") return setSpaceDown(true);
    if (e.repeat && (action === "scale-brush" || action === "fade-brush")) return;
    run(action);
  };
  const onKeyUp = (e: KeyboardEvent) => {
    if (paintKeymap.releases(e, "pan")) setSpaceDown(false);
    if (paintKeymap.releases(e, "scale-brush") || paintKeymap.releases(e, "fade-brush")) endAdjust();
  };

  const brushOutline = () => {
    const c = adjusting()?.from ?? cursor();
    if (!c || !brushLike() || spaceDown()) return null;
    const d = Math.max(4, (sizeNow() * view().zoom) / props.file.scale);
    return { transform: `rotate(${props.rotation}deg)`, left: `${c.x - d / 2}px`, top: `${c.y - d / 2}px`, width: `${d}px`, height: `${d}px` };
  };
  const keyLabel = (id: string) => chordLabel(paintKeymap.keysOf(id)[0] ?? "");
  const zoomKeys = () => ({ out: keyLabel("zoom-out"), in: keyLabel("zoom-in"), actual: keyLabel("actual-size"), fit: keyLabel("fit") });
  // The selection's outline on screen: being drawn, made, or following moved pixels.
  const outlineLoops = createMemo(() => {
    const points = draft();
    return points ? (points.length > 1 ? [points] : null) : floating()?.loops ?? selection()?.loops ?? null;
  });
  const outline = createMemo(() => outlineLoops() && loopsPath(outlineLoops()!));
  const outlinePlace = () => {
    const onScreen = `translate(${view().x} ${view().y}) scale(${ratio()})`;
    const f = draft() ? null : floating();
    if (!f) return onScreen;
    const { dx, dy, sx, sy, angle } = f.place;
    const c = { x: f.origin.x + f.origin.w / 2, y: f.origin.y + f.origin.h / 2 };
    return `${onScreen} translate(${c.x + dx} ${c.y + dy}) rotate(${(angle * 180) / Math.PI}) scale(${sx} ${sy}) translate(${-c.x} ${-c.y})`;
  };
  const symmetryAt = () => symmetryCenter(toolSettings.symmetry, doc.w, doc.h, props.file.pixelArt);
  // The lines symmetry mirrors or turns around, on screen, from the center to past the picture's edges. `moves`: what
  // dragging the line changes, left out where it can't be dragged.
  type Moves = { x?: boolean; y?: boolean };
  const symmetryLines = createMemo((): { from: Point; to: Point; grab?: Point; moves: Moves }[] => {
    const s = toolSettings.symmetry;
    if (!s.on) return [];
    const c = symmetryAt();
    const reach = Math.hypot(size().w, size().h);
    const quarter = Math.PI / 2;
    const up = { a: -quarter, edge: { x: c.x, y: 0 }, moves: { x: true } };
    const down = { a: quarter, edge: { x: c.x, y: doc.h }, moves: { x: true } };
    const left = { a: Math.PI, edge: { x: 0, y: c.y }, moves: { y: true } };
    const right = { a: 0, edge: { x: doc.w, y: c.y }, moves: { y: true } };
    const lines: { a: number; edge?: Point; moves: Moves }[] = s.mode === "across" ? [up, down] : s.mode === "updown" ? [left, right]
      : s.mode === "both" ? [up, down, left, right]
        : Array.from({ length: Math.max(1, s.count) }, (_, i) => ({ a: -quarter + (i * 2 * Math.PI) / Math.max(1, s.count), moves: {} }));
    const from = toScreen(c);
    return lines.map(({ a, edge, moves }) => ({ from, to: toScreen({ x: c.x + Math.cos(a) * reach, y: c.y + Math.sin(a) * reach }), grab: edge && toScreen(edge), moves }));
  });
  // A handle for each line that can be dragged, beside the picture but never out of sight, since painting across the
  // line has to stay possible.
  const symmetryHandles = createMemo((): { at: Point; moves: Moves }[] => {
    const s = toolSettings.symmetry;
    if (!s.on) return [];
    const c = toScreen(symmetryAt());
    const room = 18;
    const beside = (edge: number, length: number) => Math.min(length - room, Math.max(room, edge - room));
    const top = { at: { x: c.x, y: beside(view().y, stage?.clientHeight ?? 0) }, moves: { x: true, y: s.mode === "radial" } };
    const side = { at: { x: beside(view().x, stage?.clientWidth ?? 0), y: c.y }, moves: { y: true } };
    return s.mode === "updown" ? [side] : s.mode === "both" ? [top, side] : [top];
  });
  const dragSymmetry = (e: PointerEvent, moves: Moves) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const start = symmetryAt();
    const placed = (v: number, length: number) => (Math.abs(v - length / 2) * ratio() < 6 ? 0.5 : Math.min(1, Math.max(0, v / length)));
    follow(e, (p, from) => setToolSettings("symmetry", {
      ...(moves.x ? { x: placed(start.x + p.x - from.x, doc.w) } : {}), ...(moves.y ? { y: placed(start.y + p.y - from.y, doc.h) } : {}),
    }), saveToolsSoon);
  };
  // Where clone and heal copy from now.
  const copySpot = () => {
    if (tool() !== "clone" && tool() !== "heal") return null;
    const offset = cloneOffset();
    const at = cursor() && unrotate(cursor()!);
    if (!offset || !at) return cloneFrom() && toScreen(cloneFrom()!);
    return { x: at.x + offset.x * ratio(), y: at.y + offset.y * ratio() };
  };
  const toolHooks: ToolHooks = {
    get pixelArt() { return props.file.pixelArt; },
    selection: {
      get any() { return !!selection(); },
      all: () => run("select-all"),
      layer: () => {
        const pixels = activeLayer() === null ? null : doc.pixels(activeLayer()!);
        if (!pixels) return;
        const data = pixels.getContext("2d")!.getImageData(0, 0, doc.w, doc.h).data;
        const painted = Uint8Array.from({ length: doc.w * doc.h }, (_, i) => Number(data[i * 4 + 3]! > 127));
        setSelection((s) => joined(s, selectionFromMask(painted, doc.w, doc.h, toolSettings.select.feather), toolSettings.select.mode, doc.w, doc.h));
      },
      feather: (feather) => changeSelection((s) => selectionOf(s.loops, doc.w, doc.h, feather)),
      grow: (by) => changeSelection((s) => grown(s, by, doc.w, doc.h)),
      invert: () => run("invert-selection"),
      clear: () => setSelection(null),
    },
    move: {
      get place() {
        const o = objectNow();
        if (o) {
          const { w, h } = sizeOf(o);
          return { x: o.x, y: o.y, w, h, angle: o.angle, kind: o.type };
        }
        const f = floating();
        if (!f) return null;
        const [w, h] = [f.origin.w * Math.abs(f.place.sx), f.origin.h * Math.abs(f.place.sy)];
        return { x: f.origin.x + f.origin.w / 2 + f.place.dx - w / 2, y: f.origin.y + f.origin.h / 2 + f.place.dy - h / 2, w, h, angle: f.place.angle, kind: "pixels" as const };
      },
      lift: () => {
        if (editable()) float(layer()!.id);
      },
      change: (to) => {
        const o = objectNow();
        if (o) {
          const next = to.w !== undefined || to.h !== undefined ? sized(o, { ...(to.w !== undefined ? { w: to.w } : {}), ...(to.h !== undefined ? { h: to.h } : {}) }) : o;
          return changeObject({ ...next, x: to.x ?? next.x, y: to.y ?? next.y, angle: to.angle ?? next.angle });
        }
        const now = toolHooks.move.place;
        setFloating((f) => {
          if (!f || !now) return f;
          const [w, h] = [to.w ?? now.w, to.h ?? now.h];
          const [x, y] = [to.x ?? now.x, to.y ?? now.y];
          return { ...f, place: {
            sx: (Math.sign(f.place.sx) || 1) * (w / f.origin.w), sy: (Math.sign(f.place.sy) || 1) * (h / f.origin.h), angle: to.angle ?? f.place.angle,
            dx: x + w / 2 - f.origin.x - f.origin.w / 2, dy: y + h / 2 - f.origin.y - f.origin.h / 2,
          } };
        });
        showFloating();
      },
      flip: (across) => {
        const o = objectNow();
        if (o) return changeObject({ ...o, ...(across ? { flipX: !o.flipX } : { flipY: !o.flipY }) });
        setFloating((f) => f && { ...f, place: { ...f.place, ...(across ? { sx: -f.place.sx } : { sy: -f.place.sy }) } });
        showFloating();
      },
      apply: () => void commitFloating().catch(fail),
      cancel: cancelFloating,
    },
    object: {
      get locked() {
        const l = layer();
        return l && isObject(l) ? kindOf(l.object) : null;
      },
      get link() {
        const l = layer();
        const link = l && pictureOf(l)?.link;
        if (!link) return null;
        const { id } = l;
        return {
          from: props.sources.nameOf(link.channelId), gone: props.sources.linkedItem(link) === null, follows: !link.locked,
          setFollows: (on: boolean) => {
            finishObject();
            void saving.then(() => {
              const now = layers().find((x) => x.id === id);
              const picture = now && pictureOf(now);
              if (now && picture?.link) return ops.describeObject(now, JSON.stringify({ ...picture, link: { ...picture.link, locked: !on } }), on ? "Follow new versions" : "Keep this version");
            }).catch(fail);
          },
          show: () => ctx.sources!.open(link.channelId, link.itemId),
        };
      },
      rasterize: () => {
        finishObject();
        void saving.then(() => ops.rasterize()).catch(fail);
      },
      revert: () => void (async () => {
        const kept = parseObject(ownerOf(layers(), layer())?.object ?? "");
        if (kept?.type === "picture") await readArt(kept.url);
        await ops.revert((json) => {
          const o = parseObject(json);
          return o && (drawn(o)?.canvas ?? makeCanvas(doc.w, doc.h));
        });
      })().catch(fail),
      edit: () => {
        const l = layer();
        if (l) openObject(l, true);
      },
    },
    clone: { get ready() { return cloneFrom() !== null; } },
    mask: { get any() { return hasMask(); }, clear: clearMask, get busy() { return segmentBusy(); } },
    text: {
      get typing() { return !!session()?.typing; },
      get wraps() {
        const o = session()?.object;
        return o?.type === "text" && o.width !== null;
      },
      fit: () => {
        const o = objectNow();
        if (o?.type === "text") changeObject({ ...o, width: null });
      },
      done: stopTyping, cancel: cancelTyping,
    },
  };
  const keyOf = (id: string) => chordLabel(paintKeymap.keysOf(id)[0] ?? "");
  const toolList = createMemo((): ToolGroup[] => [
    ...toolGroups.map((label) => ({ label, items: shownTools().filter((t) => t.group === label).map((t) => ({
      id: t.id, label: t.label, icon: t.icon, key: keyOf(`tool-${t.id}`), hint: t.hint, on: () => tool() === t.id, run: () => setTool(t.id),
    })) })),
    { label: "Aids", items: [
      { id: "symmetry", label: "Symmetry", icon: "paint-symmetry", key: keyOf("symmetry"), hint: "Repeats what you paint, mirrored or around a point", on: () => toolSettings.symmetry.on, run: () => run("symmetry") },
      { id: "tiled", label: "Tiled view", icon: "paint-tiled", key: keyOf("tiled"), hint: "Repeats the picture around itself, for patterns", on: () => toolSettings.tiled, run: () => run("tiled") },
      { id: "onion", label: "Onion skin", icon: "paint-onion", key: keyOf("onion"), hint: "Shows the frames around this one", on: () => !!video.settings.onion, run: () => run("onion") },
    ] },
  ]);
  const pixelated = () => props.file.pixelArt || ratio() >= 2;
  const showGrid = () => props.file.grid && ratio() >= 6;

  return (
    <div class="paint-editor" tabIndex={-1} onKeyDown={onKeyDown} onKeyUp={onKeyUp} onFocusOut={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && endAdjust()}>
      <div class="paint-options">
        <ToolPalette view="paint" at="bar" groups={toolList()} openMenu={ctx.openContextMenu} />
        <div class="view-tools view-history mw-box">
          <Show when={selectionSize()}>{(rect) => <small>{rect().w} × {rect().h} px at {rect().x}, {rect().y} · Shift adds, Alt subtracts</small>}</Show>
          <Show when={simulating() || (version(), pendingCount() + doc.unsaved)}><small role="status">{simulating() ? "Wet paint" : "Saving stroke…"}</small></Show>
          <HistoryControls history={history} onError={(e) => props.onError(userMessage(e))} />
        </div>
        <div class="view-tools view-panes mw-box">
          <ShortcutsButton ctx={ctx} keymaps={[paintKeymap, historyKeymap, renameKeymap]} hints={paintHints} />
          <PaneButton panes={panes} pane="panels" icon="paint-layers" label="Layers and brushes" side="right" />
        </div>
      </div>
      <div class="paint-body">
        <ToolPalette view="paint" at="body" groups={toolList()} openMenu={ctx.openContextMenu} />
        <div class="paint-main">
          {props.tabs}
          <div class="paint-stage" ref={stage} classList={{ panning: spaceDown() || tool() === "hand", [`tool-${tool()}`]: true }}
            onPointerDown={(e) => void onPointerDown(e)} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
            onPointerLeave={() => { setCursor(null); ctx.cursors.move(null); }}
            onDblClick={(e) => {
              const there = tool() === "move" ? objectAt(toPixel(e), (o) => o.type === "text") : null;
              if (there) openObject(there, true);
            }}
            onWheel={onWheel} onContextMenu={(e) => e.preventDefault()}
            onDragOver={(e) => { if (canEdit() && [sourceDrag, "Files"].some((type) => e.dataTransfer?.types.includes(type))) e.preventDefault(); }}
            onDrop={(e) => { e.preventDefault(); if (canEdit()) void dropPicture(e.dataTransfer!, toPixel(e)).catch(fail); }}>
            <Show when={toolSettings.tiled}><canvas ref={tilesView} class="paint-tiles" aria-hidden="true" /></Show>
            <div class="paint-rotated" style={{ transform: `rotate(${props.rotation}deg)`, "transform-origin": `${center().x}px ${center().y}px` }}>
              <div class="paint-frame" classList={{ transparent: !props.file.background }}
                style={{ transform: `translate(${view().x}px, ${view().y}px)`, width: `${props.file.width * view().zoom}px`, height: `${props.file.height * view().zoom}px` }}>
                <canvas ref={display} class="paint-canvas" classList={{ pixelated: pixelated() }} width={size().w} height={size().h} />
                <canvas ref={onionView} class="paint-onion-view" classList={{ pixelated: pixelated() }} width={size().w} height={size().h} aria-hidden="true" />
                <canvas ref={maskView} class="paint-mask-view" classList={{ shown: hasMask(), pixelated: pixelated() }} width={size().w} height={size().h} />
                <Show when={showGrid()}>
                  <div class="paint-grid" style={{ "background-size": `${ratio()}px ${ratio()}px` }} />
                </Show>
              </div>
              <svg class="paint-overlay" aria-hidden="true">
                <Show when={outline()}>
                  {(points) => <>
                    <path class="paint-marquee-under" d={points()} transform={outlinePlace()} />
                    <path class="paint-marquee" d={points()} transform={outlinePlace()} />
                  </>}
                </Show>
                <Index each={symmetryLines()}>{(l) => <>
                  <line class="paint-symmetry-line" x1={l().from.x} y1={l().from.y} x2={l().to.x} y2={l().to.y} />
                  <Show when={l().grab}>
                    {(edge) => <line class="paint-symmetry-grab" classList={{ upright: !!l().moves.x }} x1={edge().x} y1={edge().y} x2={l().to.x} y2={l().to.y}
                      onPointerDown={(e) => dragSymmetry(e, l().moves)} />}
                  </Show>
                </>}</Index>
                <Index each={symmetryHandles()}>{(h) => (
                  <g class="paint-symmetry-handle" classList={{ upright: !h().moves.y, level: !h().moves.x }} transform={`translate(${h().at.x} ${h().at.y})`}
                    onPointerDown={(e) => dragSymmetry(e, h().moves)} onDblClick={() => { setToolSettings("symmetry", { x: 0.5, y: 0.5 }); saveToolsSoon(); }}>
                    <title>Drag to move the mirror line. Double-click: back to the middle</title>
                    <circle r={10} />
                    <Show when={h().moves.x}><path d="M-3,-3l-3,3l3,3M3,-3l3,3l-3,3" /></Show>
                    <Show when={h().moves.y}><path d="M-3,-3l3,-3l3,3M-3,3l3,3l3,-3" /></Show>
                  </g>
                )}</Index>
                <Show when={guide()}>
                  {(g) => <line class="paint-marquee" x1={toScreen(g()[0]).x} y1={toScreen(g()[0]).y} x2={toScreen(g()[1]).x} y2={toScreen(g()[1]).y} />}
                </Show>
                <Show when={trailing() && cursor()}>
                  {(at) => <line class="paint-symmetry-line" x1={toScreen(trailing()!).x} y1={toScreen(trailing()!).y} x2={unrotate(at()).x} y2={unrotate(at()).y} />}
                </Show>
                <Show when={copySpot()}>
                  {(p) => <path class="paint-copy-spot" d={`M${p().x - 8},${p().y}h16M${p().x},${p().y - 8}v16`} />}
                </Show>
                <Show when={floating()}>
                  {(f) => {
                    const box = () => corners(f()).map(toScreen);
                    const turn = () => turnHandle(f());
                    const top = () => ({ x: (box()[0].x + box()[1].x) / 2, y: (box()[0].y + box()[1].y) / 2 });
                    return <>
                      <polygon class="paint-transform-box" points={box().map((p) => `${p.x},${p.y}`).join(" ")} />
                      <line class="paint-transform-box" x1={top().x} y1={top().y} x2={turn().x} y2={turn().y} />
                      <For each={box()}>{(p) => <rect class="paint-handle" x={p.x - 4} y={p.y - 4} width={8} height={8} />}</For>
                      <circle class="paint-handle" cx={turn().x} cy={turn().y} r={5} />
                    </>;
                  }}
                </Show>
              </svg>
              <Show when={session()?.typing && (session()!.object as Extract<PaintObject, { type: "text" }>)}>
                {(o) => (
                  <textarea class="paint-text-input" classList={{ shrinks: o().width === null }} ref={focusWhenShown} value={o().text} aria-label="Text" spellcheck={false}
                    style={{
                      ...typingPlace(), "caret-color": toolSettings.color,
                      "font-size": `${toolSettings.text.size}px`, "font-family": fontStack(toolSettings.text.font),
                      "font-weight": toolSettings.text.bold ? "bold" : "normal", "font-style": toolSettings.text.italic ? "italic" : "normal",
                      "line-height": toolSettings.text.lineHeight, "letter-spacing": `${toolSettings.text.spacing}em`, "text-align": toolSettings.text.align,
                    }}
                    onPointerDown={(e) => e.stopPropagation()}
                    onInput={(e) => {
                      const text = e.currentTarget.value;
                      setSession((s) => s && { ...s, object: { ...objectNow()!, text } as PaintObject });
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Escape" || (e.key === "Enter" && (e.ctrlKey || e.metaKey))) { e.preventDefault(); e.stopPropagation(); stopTyping(); stage.closest<HTMLElement>(".paint-editor")?.focus(); }
                    }} />
                )}
              </Show>
              <Show when={objectBox()}>
                {(box) => (
                  <svg class="paint-overlay paint-object-box">
                    <polygon class="paint-transform-box" points={box().corners.map((p) => `${p.x},${p.y}`).join(" ")} />
                    <line class="paint-transform-box" x1={box().top.x} y1={box().top.y} x2={box().turn.x} y2={box().turn.y} />
                    <Index each={box().handles}>{(h) => (
                      <rect class="paint-handle" x={h().at.x - 5} y={h().at.y - 5} width={10} height={10} style={{ cursor: h().handle.y ? "crosshair" : "ew-resize" }}
                        onPointerDown={(e) => resizeObject(e, h().handle)} />
                    )}</Index>
                    <circle class="paint-handle" cx={box().turn.x} cy={box().turn.y} r={6} style={{ cursor: "grab" }} onPointerDown={turnObject}><title>Drag to turn (Shift: in steps)</title></circle>
                    <Show when={tool() !== "move"}>
                      <g class="paint-object-grip" transform={`translate(${box().corners[0]!.x - 16} ${box().corners[0]!.y - 16})`} onPointerDown={moveObject}>
                        <title>Drag to move it</title>
                        <circle r={10} />
                        <path d="M-5,0h10M0,-5v10M-5,0l2,-2M-5,0l2,2M5,0l-2,-2M5,0l-2,2M0,-5l-2,2M0,-5l2,2M0,5l-2,-2M0,5l2,-2" />
                      </g>
                    </Show>
                  </svg>
                )}
              </Show>
            </div>
            <Show when={othersGenerating().length > 0}>
              <div class="paint-generating" role="status">
                <span>{othersGenerating().map((o) => o.name).join(", ")} {othersGenerating().length === 1 ? "is" : "are"} generating</span>
                <Show when={othersGenerating().find((o) => o.share !== null)} fallback={<div class="paint-generating-bar"><div /></div>}>
                  {(o) => <ProgressBar value={o().share!} label={`${o().name} is generating`} />}
                </Show>
              </div>
            </Show>
            <Show when={brushOutline()}>{(style) => <div class="paint-brush-outline" classList={{ square: brush().settings.tip === "pixel-square" }} style={style()} />}</Show>
            <Show when={adjusting()}>
              {(a) => (
                <div class="paint-adjust-label mw-box" style={{ left: `${a().from.x}px`, top: `${a().from.y}px` }}>
                  {a().kind === "size" ? `${sizeNow()} px` : `${Math.round(amountNow() * 100)}%`}
                </div>
              )}
            </Show>
            <button class="mw-button mw-box" style={{ position: "absolute", left: "50%", transform: "translateX(-50%)", bottom: "8px", "z-index": 5 }} title="Show one image pixel per screen pixel" onPointerDown={(e) => e.stopPropagation()} onClick={actualSize}>
              {size().w} × {size().h} px · 1:1
            </button>
            <ZoomBar zoom={ratio() * devicePixelRatio} onZoomOut={() => zoomBy(1 / 1.25)} onZoomIn={() => zoomBy(1.25)}
              onActual={actualSize} onFit={fit} fitLabel="Fit the picture" keys={zoomKeys()} />
            <Show when={!canEdit()}>
              <p class="design-readonly">You can look but not paint: you need the "Edit content" permission.</p>
            </Show>
          </div>
        </div>
        <div class="design-side paint-side" ref={panes.ref("panels")} classList={panes.classes("panels", "right")} style={{ width: panelWidth("paint.panels") ? `${panelWidth("paint.panels")}px` : undefined }}>
          <PaintPanels relight={relight} ctx={ctx} file={props.file} doc={doc} ops={ops} layers={layers()} activeLayer={activeLayer()} onActiveLayer={setActiveLayer}
            renamingLayer={renamingLayer()} onRenamingLayer={setRenamingLayer} version={version()} generation={generation} adjust={colorAdjust} tool={toolHooks} video={video}
            selectedArea={selectedArea}
            brushes={props.brushes} installed={props.installed} palettes={props.palettes} canEdit={canEdit()} onError={props.onError} />
          <ResizeHandle edge="left" label="Resize panels" setWidth={(w) => setPanelWidth("paint.panels", w)} save={() => savePanelWidth("paint.panels")} />
        </div>
      </div>
    </div>
  );
}

// Shift keeps lines at 45 degree steps and shapes square.
function constrain(shape: ShapeKind, a: { x: number; y: number }, b: { x: number; y: number }) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  if (shape === "line") {
    const angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
    const length = Math.hypot(dx, dy);
    return { x: a.x + Math.cos(angle) * length, y: a.y + Math.sin(angle) * length };
  }
  const side = Math.max(Math.abs(dx), Math.abs(dy));
  return { x: a.x + Math.sign(dx || 1) * side, y: a.y + Math.sign(dy || 1) * side };
}
