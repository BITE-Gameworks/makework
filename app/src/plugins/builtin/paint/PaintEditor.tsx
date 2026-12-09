// One open project: its picture to paint on, the tool options above it, and the color, brush and layer panels.
import { setImage } from "./data";
import { For, Show, createEffect, createMemo, createSignal, on, onCleanup, onMount } from "solid-js";
import { userMessage } from "../../../api/client";
import HistoryControls from "../../../ui/HistoryControls";
import { chordLabel, historyKeymap, renameKeymap } from "../../../core/keymap";
import { Icon } from "../../../theme/icons";
import ResizeHandle from "../../../ui/ResizeHandle";
import { Switch } from "../../../ui/Switch";
import { createLive } from "../../live";
import type { ChannelContext } from "../../types";
import { clampZoom, zoomAt, type Viewport } from "../canvas/camera";
import { panelWidth, savePanelWidth, setPanelWidth } from "../canvas/panels";
import ZoomBar from "../canvas/ZoomBar";
import { NumberField } from "../design/fields";
import { StrokeRenderer, isPixelTip, tipMask, type Brush } from "./brushes";
import { loadProject, pixelSize, type InstalledBrush, type Palette, type PaintFile } from "./model";
import { paintHints, paintKeymap, withKey } from "./keys";
import ShortcutsButton from "../../ShortcutsButton";
import { PaneButton, createPanes } from "../../../ui/narrowPanes";
import { filesContent } from "./content";
import { layerOps } from "./layerOps";
import { PaintPanels } from "./Panels";
import { PaintDoc, clampRegion, drawShape, floodMask, hardenAlpha, makeCanvas, type Preview, type Region, type ShapeKind } from "./raster";
import { RetouchStroke } from "./retouch";
import {
  changedRegion, corners, crop, drawFloating, keepInside, lift, placed, rectPoints, selectionOf, type Floating, type Placement, type Selection,
} from "./selection";
import Select from "../../../ui/Select";
import { focusWhenShown } from "../../../ui/focus";
import { brushSlot, saveToolsSoon, setToolSettings, toolSettings, tools, useColor, type Tool } from "./tools";

export interface EditorControls {
  doc: PaintDoc;
  fit(): void;
}

const maxBrush = 1000;
const fonts = [
  { value: "sans-serif", label: "Sans serif" }, { value: "serif", label: "Serif" }, { value: "monospace", label: "Monospace" },
  { value: "cursive", label: "Handwriting" }, { value: "fantasy", label: "Display" },
];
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

export default function PaintEditor(props: {
  ctx: ChannelContext;
  file: PaintFile;
  brushes: Brush[];
  installed: InstalledBrush[];
  palettes: Palette[];
  onError(message: string): void;
  controls?(c: EditorControls): void;
}) {
  const ctx = props.ctx;
  const api = ctx.api;
  const canEdit = () => ctx.can("edit_content");
  const [version, setVersion] = createSignal(0);
  const panes = createPanes<"panels">("paint");
  const [renamingLayer, setRenamingLayer] = createSignal<number | null>(null);
  const doc = new PaintDoc(api, filesContent(ctx.files), props.file, () => {
    setVersion((n) => n + 1);
    redraw();
  });
  const project = createLive(api, { layers: [], strokes: [] } as Awaited<ReturnType<typeof loadProject>>, () => props.file.id, () => loadProject(api, props.file.id));
  createEffect(() => {
    const value = project.value;
    void doc.sync(props.file, [...value.layers], [...value.strokes]);
  });
  const layers = () => (version(), project.value.layers);
  const [activeLayer, setActiveLayer] = createSignal<number | null>(null);
  createEffect(() => {
    const list = layers();
    if (!list.some((l) => l.id === activeLayer())) setActiveLayer(list[list.length - 1]?.id ?? null);
  });
  const layer = () => layers().find((l) => l.id === activeLayer()) ?? null;
  const size = createMemo(() => pixelSize(props.file));

  const [view, setView] = createSignal<Viewport>({ x: 0, y: 0, zoom: 1 });
  const ratio = () => view().zoom / props.file.scale;
  let stage!: HTMLDivElement;
  let display!: HTMLCanvasElement;
  let frame = 0;
  let preview: Preview | null = null;
  const redraw = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (!display) return;
      if (display.width !== doc.w || display.height !== doc.h) {
        display.width = doc.w;
        display.height = doc.h;
      }
      doc.composite(display.getContext("2d")!, preview);
    });
  };
  onCleanup(() => cancelAnimationFrame(frame));

  const fit = () => {
    const box = stage?.getBoundingClientRect();
    if (!box || box.width === 0) return;
    const zoom = clampZoom(Math.min((box.width - 48) / props.file.width, (box.height - 48) / props.file.height));
    setView({ zoom, x: (box.width - props.file.width * zoom) / 2, y: (box.height - props.file.height * zoom) / 2 });
  };
  onMount(() => {
    requestAnimationFrame(fit);
    props.controls?.({ doc, fit });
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

  const tool = () => toolSettings.tool;
  const setTool = (t: Tool) => {
    setToolSettings("tool", t);
    saveToolsSoon();
  };
  const slotOf = (t: Tool) => brushSlot(t === "eraser" ? "eraser" : "brush", props.file.pixelArt);
  const slot = () => slotOf(tool());
  const brushOf = (t: Tool) => props.brushes.find((b) => b.key === toolSettings[slotOf(t)].key) ?? props.brushes[0];
  const brush = () => brushOf(tool());
  const brushLike = () => ["brush", "eraser", "smudge", "blur"].includes(tool());
  // Tips load before they are needed, so the first dab isn't late.
  createEffect(() => void Promise.resolve(tipMask(brush())).catch(() => {}));

  const toPixel = (e: PointerEvent | MouseEvent) => {
    const box = stage.getBoundingClientRect();
    const v = view();
    return { x: ((e.clientX - box.left - v.x) / v.zoom) * props.file.scale, y: ((e.clientY - box.top - v.y) / v.zoom) * props.file.scale };
  };
  const pressureOf = (e: PointerEvent) => (e.pointerType === "pen" ? Math.max(0.02, e.pressure) : 1);

  const [cursor, setCursor] = createSignal<{ x: number; y: number } | null>(null);
  const [spaceDown, setSpaceDown] = createSignal(false);
  type Point = { x: number; y: number };
  let gesture: { kind: "pan"; from: Point; view: Viewport } | { kind: "paint"; renderer: StrokeRenderer; buffer: HTMLCanvasElement; last: Point & { pressure: number } }
    | { kind: "shape"; shape: ShapeKind; from: Point; buffer: HTMLCanvasElement; bounds: Region }
    | { kind: "select"; from: Point; lasso: boolean }
    | { kind: "move"; from: Point; start: Placement }
    | { kind: "scale"; from: Point; start: Placement }
    | { kind: "turn"; from: Point; start: Placement }
    | { kind: "retouch"; stroke: RetouchStroke; layerId: number } | null = null;
  let buffer: HTMLCanvasElement | null = null;
  // Painting stays inside the selection: a buffer made while there is one is clipped to it.
  const freshBuffer = () => {
    const sel = selection();
    if (sel || !buffer || buffer.width !== doc.w || buffer.height !== doc.h) buffer = makeCanvas(doc.w, doc.h);
    else buffer.getContext("2d")!.clearRect(0, 0, doc.w, doc.h);
    if (sel) buffer.getContext("2d")!.clip(sel.path);
    return buffer;
  };

  const [selection, setSelection] = createSignal<Selection | null>(null);
  const [draft, setDraft] = createSignal<Point[] | null>(null);
  const [floating, setFloating] = createSignal<Floating | null>(null);
  const [typing, setTyping] = createSignal<{ at: Point; text: string } | null>(null);

  const editable = () => {
    const l = layer();
    if (!canEdit()) return false;
    if (!l) {
      props.onError("Add a layer to paint on.");
      return false;
    }
    if (l.locked || !l.visible) {
      props.onError(l.locked ? `${l.name} is locked.` : `${l.name} is hidden.`);
      return false;
    }
    return true;
  };

  const record = (label: string, icon: string, step: { undo(): Promise<unknown>; redo(): Promise<unknown> } | null) => {
    if (step) ctx.history.push({ label, icon, undo: step.undo, redo: step.redo });
  };
  const fail = (e: unknown) => props.onError(userMessage(e));

  // The picture flattened, saved a little after painting here stops, and when it closes.
  let imageTimer: ReturnType<typeof setTimeout> | undefined;
  const saveImage = async () => {
    if (imageTimer === undefined) return;
    clearTimeout(imageTimer);
    imageTimer = undefined;
    const file = props.file;
    await setImage(api, file.id, await doc.content.store(await doc.png(true), `${file.name}.png`));
  };
  doc.onEdit = () => {
    clearTimeout(imageTimer);
    imageTimer = setTimeout(() => void saveImage().catch(fail), imageDelay);
  };
  onCleanup(() => void saveImage().catch(() => {}));
  const ops = layerOps(ctx, doc, () => props.file.id, layers, layer, setActiveLayer, fail);

  const pick = (e: PointerEvent | MouseEvent) => {
    const p = toPixel(e);
    const found = doc.colorAt(Math.floor(p.x), Math.floor(p.y));
    if (found && found.alpha > 0) useColor(found.color);
  };

  // A pen or mouse button bound to an action (the pen's eraser end erases); the plain button uses the tool.
  const onPointerDown = async (e: PointerEvent) => {
    const action = paintKeymap.find(e);
    const erasing = action === "erase-stroke";
    if (action === "pan" || (e.button === 0 && (spaceDown() || tool() === "hand"))) {
      gesture = { kind: "pan", from: { x: e.clientX, y: e.clientY }, view: view() };
      stage.setPointerCapture(e.pointerId);
      return;
    }
    if (action === "pick") return pick(e);
    if (action && !erasing) return run(action);
    const other = historyKeymap.find(e);
    if (other) return void (other === "undo" ? ctx.history.undo() : ctx.history.redo()).catch(fail);
    if (!erasing && e.button !== 0) return;
    const t: Tool = erasing ? "eraser" : tool();
    if (t === "picker" || (e.altKey && (t === "brush" || t === "fill"))) return pick(e);
    if (t === "select" || t === "lasso") {
      const from = toPixel(e);
      gesture = { kind: "select", from, lasso: t === "lasso" };
      setDraft([from]);
      stage.setPointerCapture(e.pointerId);
      return;
    }
    if (t === "text") {
      if (typing()) return void commitText().catch(fail);
      if (editable()) setTyping({ at: toPixel(e), text: "" });
      return;
    }
    if (!editable()) return;
    const l = layer()!;
    const p = toPixel(e);
    stage.setPointerCapture(e.pointerId);
    if (t === "move") return startMove(e, l.id);
    if (t === "smudge" || t === "blur") {
      const pixels = doc.pixels(l.id);
      if (!pixels) return;
      const work = makeCanvas(doc.w, doc.h);
      work.getContext("2d")!.drawImage(pixels, 0, 0);
      const stroke = new RetouchStroke(work, t, toolSettings[t].size, toolSettings[t].strength, e.pointerType === "pen", selection());
      stroke.add({ ...p, pressure: pressureOf(e) });
      gesture = { kind: "retouch", stroke, layerId: l.id };
      preview = { layerId: l.id, buffer: work, mode: "replace", opacity: 1, alphaLock: false };
      return redraw();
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
      const renderer = new StrokeRenderer(target.getContext("2d")!, b, mask, t === "eraser" ? "#000000" : toolSettings.color, toolSettings[slotOf(t)].size);
      const point = { ...p, pressure: pressureOf(e) };
      renderer.add(point);
      gesture = { kind: "paint", renderer, buffer: target, last: point };
      preview = { layerId: l.id, buffer: target, mode: t === "eraser" ? "erase" : "over", opacity: toolSettings[slotOf(t)].opacity, alphaLock: l.alphaLock };
      redraw();
    } else if (t === "line" || t === "rect" || t === "ellipse") {
      const target = freshBuffer();
      gesture = { kind: "shape", shape: t, from: snap(p), buffer: target, bounds: { x: 0, y: 0, w: 0, h: 0 } };
      preview = { layerId: l.id, buffer: target, mode: "over", opacity: toolSettings.shape.opacity, alphaLock: l.alphaLock };
    } else if (t === "fill") void bucket(p.x, p.y);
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
      else setDraft(rectPoints(g.from, e.shiftKey ? constrain("rect", g.from, to) : to, props.file.pixelArt));
    } else if ((g.kind === "move" || g.kind === "scale" || g.kind === "turn") && f) {
      setFloating({ ...f, place: transformed(g, f, toPixel(e), e.shiftKey) });
      showFloating();
    } else if (g.kind === "retouch") {
      const samples = typeof e.getCoalescedEvents === "function" ? e.getCoalescedEvents() : [];
      for (const s of samples.length ? samples : [e]) g.stroke.add({ ...toPixel(s), pressure: pressureOf(s) });
      redraw();
    } else if (g.kind === "paint") {
      const samples = typeof e.getCoalescedEvents === "function" ? e.getCoalescedEvents() : [];
      for (const s of samples.length ? samples : [e]) {
        const point = { ...toPixel(s), pressure: pressureOf(s) };
        g.renderer.add(point);
        g.last = point;
      }
      redraw();
    } else if (g.kind === "shape") {
      const c = g.buffer.getContext("2d")!;
      c.clearRect(0, 0, doc.w, doc.h);
      let to = snap(toPixel(e));
      if (e.shiftKey) to = constrain(g.shape, g.from, to);
      g.bounds = drawShape(c, g.shape, g.from, to, {
        color: toolSettings.color, fill: toolSettings.shape.fill, outline: toolSettings.shape.outline || g.shape === "line",
        width: toolSettings.shape.width, pixel: props.file.pixelArt,
      });
      redraw();
    }
  };

  const onPointerUp = () => {
    const g = gesture;
    gesture = null;
    if (g?.kind === "select") {
      const points = draft() ?? [];
      setDraft(null);
      return setSelection(selectionOf(points, doc.w, doc.h));
    }
    if (g?.kind === "retouch") {
      preview = null;
      const region = g.stroke.dirty && clampRegion(g.stroke.dirty, doc.w, doc.h);
      if (region) {
        const kind = g.stroke.kind;
        doc.replace(g.layerId, crop(g.stroke.work, region), region)
          .then((step) => record(kind === "smudge" ? "Smudge" : "Blur", `paint-${kind}`, step), fail);
      }
      return redraw();
    }
    if (!g || g.kind === "pan" || g.kind === "move" || g.kind === "scale" || g.kind === "turn" || !preview) return;
    const p = preview;
    preview = null;
    if (g.kind === "paint") {
      g.renderer.finish(g.last);
      const d = g.renderer.dirty;
      const region = clampRegion(d, doc.w, doc.h);
      if (!region) return redraw();
      const erase = p.mode === "erase";
      doc.commit(p.layerId, g.buffer, region, erase ? "erase" : "over", p.opacity, p.alphaLock)
        .then((step) => record(erase ? "Erase" : "Paint", erase ? "paint-eraser" : "paint-brush", step), fail);
      buffer = null;
    } else if (g.kind === "shape") {
      doc.commit(p.layerId, g.buffer, g.bounds, "over", p.opacity, p.alphaLock).then((step) => record(`Draw ${g.shape}`, `design-${g.shape}`, step), fail);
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
    const screen = { x: e.clientX - box.left, y: e.clientY - box.top };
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
    const pixels = doc.pixels(layerId);
    const lifted = pixels && lift(layerId, pixels, selection());
    if (!lifted) return props.onError("There is nothing on this layer to move.");
    liftedSelection = selection();
    floatBuffer = makeCanvas(doc.w, doc.h);
    setFloating(lifted);
    setSelection(null);
    preview = { layerId, buffer: floatBuffer, mode: "replace", opacity: 1, alphaLock: false };
    showFloating();
    gesture = { kind: "move", from: p, start: lifted.place };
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
    setSelection(liftedSelection ? selectionOf(f.outline.map((q) => placed(f, q)), doc.w, doc.h) : null);
    redraw();
    const region = moved ? changedRegion(f, doc.w, doc.h) : null;
    if (region) record("Move", "paint-move", await doc.replace(f.layerId, crop(out, region), region));
  };
  const cancelFloating = () => {
    if (!floating()) return;
    setFloating(null);
    preview = null;
    setSelection(liftedSelection);
    redraw();
  };
  createEffect(on([tool, activeLayer], () => {
    void commitFloating().catch(fail);
    if (tool() !== "text") void commitText().catch(fail);
  }, { defer: true }));

  const commitText = async () => {
    const t = typing();
    setTyping(null);
    const l = layer();
    if (!t || !t.text.trim() || !l || !editable()) return;
    const target = freshBuffer();
    const c = target.getContext("2d")!;
    const { size, font, bold, opacity } = toolSettings.text;
    c.font = `${bold ? "bold " : ""}${size}px ${font}`;
    c.fillStyle = toolSettings.color;
    c.textBaseline = "top";
    const lines = t.text.split("\n");
    const lineHeight = size * 1.25;
    let width = 0;
    lines.forEach((line, i) => {
      c.fillText(line, t.at.x, t.at.y + i * lineHeight);
      width = Math.max(width, c.measureText(line).width);
    });
    const bounds = { x: t.at.x - size / 4, y: t.at.y - size / 4, w: width + size / 2, h: lines.length * lineHeight + size / 2 };
    if (props.file.pixelArt) hardenAlpha(c, bounds);
    record("Text", "design-text", await doc.commit(l.id, target, bounds, "over", opacity, l.alphaLock));
  };

  const bucket = async (px: number, py: number) => {
    const l = layer()!;
    const x = Math.floor(px);
    const y = Math.floor(py);
    let source: HTMLCanvasElement | null;
    if (toolSettings.fill.sampleAll) {
      source = makeCanvas(doc.w, doc.h);
      doc.composite(source.getContext("2d")!, null, false);
    } else source = doc.pixels(l.id);
    if (!source) return;
    const data = source.getContext("2d")!.getImageData(0, 0, doc.w, doc.h).data;
    const found = floodMask(data, doc.w, doc.h, x, y, toolSettings.fill.tolerance, toolSettings.fill.contiguous);
    if (!found) return;
    const target = freshBuffer();
    const tctx = target.getContext("2d")!;
    const b = found.bounds;
    const img = tctx.createImageData(b.w, b.h);
    const n = parseInt(toolSettings.color.slice(1), 16);
    for (let yy = 0; yy < b.h; yy++) for (let xx = 0; xx < b.w; xx++) {
      if (!found.mask[(b.y + yy) * doc.w + b.x + xx]) continue;
      const i = (yy * b.w + xx) * 4;
      img.data[i] = (n >> 16) & 255;
      img.data[i + 1] = (n >> 8) & 255;
      img.data[i + 2] = n & 255;
      img.data[i + 3] = 255;
    }
    tctx.putImageData(img, b.x, b.y);
    keepInside(target, selection());
    try {
      record("Fill", "paint-bucket", await doc.commit(l.id, target, b, "over", toolSettings.fill.opacity, l.alphaLock));
    } catch (e) {
      fail(e);
    }
    buffer = null;
  };

  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const box = stage.getBoundingClientRect();
    if (e.ctrlKey || e.metaKey) {
      setView((v) => zoomAt(v, { x: e.clientX - box.left, y: e.clientY - box.top }, v.zoom * Math.exp(-e.deltaY * 0.01)));
    } else setView((v) => ({ ...v, x: v.x - (e.shiftKey ? e.deltaY : e.deltaX), y: v.y - (e.shiftKey ? 0 : e.deltaY) }));
  };

  // The size and opacity (strength for smudge and blur) of the brush-like tool in use.
  const retouching = () => tool() === "smudge" || tool() === "blur";
  const sizeNow = () => (retouching() ? toolSettings[tool() as "smudge"].size : toolSettings[slot()].size);
  const setSize = (v: number) => setToolSettings(retouching() ? tool() as "smudge" : slot(), "size", Math.min(maxBrush, Math.max(1, v)));
  const amountNow = () => (retouching() ? toolSettings[tool() as "smudge"].strength : toolSettings[slot()].opacity);
  const setAmount = (v: number) => {
    const value = Math.min(1, Math.max(0.01, v));
    if (retouching()) setToolSettings(tool() as "smudge", "strength", value);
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
    if (!sel) return ops.clear();
    if (!l || !editable()) return;
    const target = freshBuffer();
    target.getContext("2d")!.fill(sel.path);
    record("Clear", "delete", await doc.commit(l.id, target, sel.bounds, "erase", 1, false));
  };

  const swapColors = () => {
    const { color, secondary } = toolSettings;
    setToolSettings({ color: secondary, secondary: color });
    saveToolsSoon();
  };

  const run = (action: string) => {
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
      case "select-all": return setSelection(selectionOf(rectPoints({ x: 0, y: 0 }, { x: doc.w, y: doc.h }, true), doc.w, doc.h));
      case "deselect": return floating() ? cancelFloating() : setSelection(null);
      case "apply": return void commitFloating().catch(fail);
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
      e.preventDefault();
      if (floating()) return cancelFloating();
      return void (undo === "undo" ? ctx.history.undo() : ctx.history.redo()).catch(fail);
    }
    const action = renameKeymap.is(e, "rename") ? "rename" : paintKeymap.find(e);
    if (!action) return;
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
    return { left: `${c.x - d / 2}px`, top: `${c.y - d / 2}px`, width: `${d}px`, height: `${d}px` };
  };
  const keyLabel = (id: string) => chordLabel(paintKeymap.keysOf(id)[0] ?? "");
  const zoomKeys = () => ({ out: keyLabel("zoom-out"), in: keyLabel("zoom-in"), actual: keyLabel("actual-size"), fit: keyLabel("fit") });
  // The selection's outline on screen: being drawn, made, or following moved pixels.
  const outline = () => {
    const f = floating();
    const points = draft() ?? (f ? f.outline.map((q) => placed(f, q)) : selection()?.points);
    return points && points.length > 1 ? points.map((q) => { const p = toScreen(q); return `${p.x},${p.y}`; }).join(" ") : null;
  };
  const pixelated = () => props.file.pixelArt || ratio() >= 2;
  const showGrid = () => props.file.grid && ratio() >= 6;

  return (
    <div class="paint-editor" tabIndex={-1} onKeyDown={onKeyDown} onKeyUp={onKeyUp} onFocusOut={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && endAdjust()}>
      <div class="paint-options">
        <div class="view-tools mw-box" role="toolbar" aria-label="Tools">
          <For each={tools}>
            {(t) => (
              <button class="icon-button" classList={{ on: tool() === t.id }} title={withKey(t.label, `tool-${t.id}`)} aria-label={t.label}
                aria-pressed={tool() === t.id} onClick={() => setTool(t.id)}>
                <Icon name={t.icon} />
              </button>
            )}
          </For>
        </div>
        <ToolOptions pixelArt={props.file.pixelArt} floating={!!floating()} onApply={() => void commitFloating().catch(fail)} onCancel={cancelFloating} />
        <div class="view-tools view-history mw-box">
          <HistoryControls history={ctx.history} onError={(e) => props.onError(userMessage(e))} />
        </div>
        <div class="view-tools view-panes mw-box">
          <PaneButton panes={panes} pane="panels" icon="paint-layers" label="Layers and brushes" side="right" />
        </div>
      </div>
      <div class="paint-body">
        <div class="paint-stage" ref={stage} classList={{ panning: spaceDown() || tool() === "hand", [`tool-${tool()}`]: true }}
          onPointerDown={(e) => void onPointerDown(e)} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
          onPointerLeave={() => { setCursor(null); ctx.cursors.move(null); }}
          onWheel={onWheel} onContextMenu={(e) => e.preventDefault()}>
          <div class="paint-frame" classList={{ transparent: !props.file.background }}
            style={{ transform: `translate(${view().x}px, ${view().y}px)`, width: `${props.file.width * view().zoom}px`, height: `${props.file.height * view().zoom}px` }}>
            <canvas ref={display} class="paint-canvas" classList={{ pixelated: pixelated() }} width={size().w} height={size().h} />
            <Show when={showGrid()}>
              <div class="paint-grid" style={{ "background-size": `${ratio()}px ${ratio()}px` }} />
            </Show>
          </div>
          <Show when={brushOutline()}>{(style) => <div class="paint-brush-outline" classList={{ square: brush().settings.tip === "pixel-square" }} style={style()} />}</Show>
          <svg class="paint-overlay" aria-hidden="true">
            <Show when={outline()}>
              {(points) => <>
                <polygon class="paint-marquee-under" points={points()} />
                <polygon class="paint-marquee" points={points()} />
              </>}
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
          <Show when={typing()}>
            {(t) => (
              <textarea class="paint-text-input" ref={focusWhenShown} value={t().text} aria-label="Text to paint"
                style={{
                  left: `${toScreen(t().at).x}px`, top: `${toScreen(t().at).y}px`, color: toolSettings.color,
                  "font-size": `${toolSettings.text.size * ratio()}px`, "font-family": toolSettings.text.font, "font-weight": toolSettings.text.bold ? "bold" : "normal",
                }}
                onInput={(e) => setTyping({ at: t().at, text: e.currentTarget.value })}
                onKeyDown={(e) => {
                  if (e.key === "Escape") { e.preventDefault(); setTyping(null); }
                  else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void commitText().catch(fail); }
                }}
                onPointerDown={(e) => e.stopPropagation()} />
            )}
          </Show>
          <Show when={adjusting()}>
            {(a) => (
              <div class="paint-adjust-label mw-box" style={{ left: `${a().from.x}px`, top: `${a().from.y}px` }}>
                {a().kind === "size" ? `${sizeNow()} px` : `${Math.round(amountNow() * 100)}%`}
              </div>
            )}
          </Show>
          <ZoomBar zoom={view().zoom} onZoomOut={() => zoomBy(1 / 1.25)} onZoomIn={() => zoomBy(1.25)}
            onActual={actualSize} onFit={fit} fitLabel="Fit the picture" keys={zoomKeys()} />
          <ShortcutsButton ctx={ctx} keymaps={[paintKeymap, historyKeymap, renameKeymap]} hints={paintHints} />
          <Show when={!canEdit()}>
            <p class="design-readonly">You can look but not paint: you need the "Edit content" permission.</p>
          </Show>
        </div>
        <div class="design-side paint-side" ref={panes.ref("panels")} classList={panes.classes("panels", "right")} style={{ width: panelWidth("paint.panels") ? `${panelWidth("paint.panels")}px` : undefined }}>
          <PaintPanels ctx={ctx} file={props.file} doc={doc} ops={ops} layers={layers()} activeLayer={activeLayer()} onActiveLayer={setActiveLayer}
            renamingLayer={renamingLayer()} onRenamingLayer={setRenamingLayer} version={version()}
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

function ToolOptions(props: { pixelArt: boolean; floating: boolean; onApply(): void; onCancel(): void }) {
  const tool = () => toolSettings.tool;
  const slot = () => brushSlot(tool() === "eraser" ? "eraser" : "brush", props.pixelArt);
  const set = (path: () => void) => {
    path();
    saveToolsSoon();
  };
  return (
    <div class="paint-tool-options">
      <Show when={tool() === "brush" || tool() === "eraser"}>
        <NumberField label="Size" title="Brush size in pixels ([ and ], or hold F and move)" value={toolSettings[slot()].size} min={1} max={1000} decimals={0} suffix="px"
          onPreview={(v) => setToolSettings(slot(), "size", v)} onCommit={(v) => set(() => setToolSettings(slot(), "size", v))} />
        <NumberField label="%" title="Opacity of a stroke (%)" value={toolSettings[slot()].opacity} min={0} max={1} scale={100} decimals={0}
          onPreview={(v) => setToolSettings(slot(), "opacity", v)} onCommit={(v) => set(() => setToolSettings(slot(), "opacity", v))} />
      </Show>
      <Show when={tool() === "line" || tool() === "rect" || tool() === "ellipse"}>
        <NumberField label="Width" title="Outline width in pixels" value={toolSettings.shape.width} min={1} max={500} decimals={0} suffix="px"
          onCommit={(v) => set(() => setToolSettings("shape", "width", v))} />
        <Show when={tool() !== "line"}>
          <button class="icon-button" classList={{ on: toolSettings.shape.fill }} title="Filled" aria-label="Filled" aria-pressed={toolSettings.shape.fill}
            onClick={() => set(() => setToolSettings("shape", "fill", !toolSettings.shape.fill))}><Icon name="paint-bucket" /></button>
          <button class="icon-button" classList={{ on: toolSettings.shape.outline }} title="Outlined" aria-label="Outlined" aria-pressed={toolSettings.shape.outline}
            onClick={() => set(() => setToolSettings("shape", "outline", !toolSettings.shape.outline))}><Icon name="design-rect" /></button>
        </Show>
        <NumberField label="%" title="Opacity (%)" value={toolSettings.shape.opacity} min={0} max={1} scale={100} decimals={0}
          onCommit={(v) => set(() => setToolSettings("shape", "opacity", v))} />
      </Show>
      <Show when={tool() === "fill"}>
        <NumberField label="Tolerance" title="How different a color can be and still be filled (0 to 255)" value={toolSettings.fill.tolerance} min={0} max={255} decimals={0}
          onCommit={(v) => set(() => setToolSettings("fill", "tolerance", v))} />
        <Switch label="Touching only" title="Fill only the area around the click, not every pixel of that color" checked={toolSettings.fill.contiguous}
          onChange={(on) => set(() => setToolSettings("fill", "contiguous", on))} />
        <Switch label="All layers" title="Find the area in the whole picture, not just this layer" checked={toolSettings.fill.sampleAll}
          onChange={(on) => set(() => setToolSettings("fill", "sampleAll", on))} />
      </Show>
      <Show when={tool() === "picker"}><span class="paint-hint">Click to pick a color. Alt-click picks with the brush too.</span></Show>
      <Show when={tool() === "select" || tool() === "lasso"}>
        <span class="paint-hint">{tool() === "select" ? "Drag a rectangle (Shift: a square)." : "Draw around what to select."} Painting stays inside it.</span>
      </Show>
      <Show when={tool() === "move"}>
        <Show when={props.floating} fallback={<span class="paint-hint">Drag to move the selection, or the whole layer.</span>}>
          <button class="mw-button primary mw-box" onClick={() => props.onApply()}>Apply</button>
          <button class="mw-button mw-box" onClick={() => props.onCancel()}>Cancel</button>
        </Show>
      </Show>
      <Show when={tool() === "smudge" || tool() === "blur"}>
        <NumberField label="Size" title="Size in pixels ([ and ], or hold F and move)" value={toolSettings[tool() as "smudge"].size} min={1} max={1000} decimals={0} suffix="px"
          onCommit={(v) => set(() => setToolSettings(tool() as "smudge", "size", v))} />
        <NumberField label="Strength" title="How much each dab changes (%)" value={toolSettings[tool() as "smudge"].strength} min={0.01} max={1} scale={100} decimals={0}
          onCommit={(v) => set(() => setToolSettings(tool() as "smudge", "strength", v))} />
      </Show>
      <Show when={tool() === "text"}>
        <NumberField label="Size" title="Text size in pixels" value={toolSettings.text.size} min={4} max={1000} decimals={0} suffix="px"
          onCommit={(v) => set(() => setToolSettings("text", "size", v))} />
        <Select label="Font" value={toolSettings.text.font} options={fonts} onChange={(font) => set(() => setToolSettings("text", "font", font))} />
        <button class="icon-button" classList={{ on: toolSettings.text.bold }} title="Bold" aria-label="Bold" aria-pressed={toolSettings.text.bold}
          onClick={() => set(() => setToolSettings("text", "bold", !toolSettings.text.bold))}><Icon name="format-bold" /></button>
        <NumberField label="%" title="Opacity (%)" value={toolSettings.text.opacity} min={0} max={1} scale={100} decimals={0}
          onCommit={(v) => set(() => setToolSettings("text", "opacity", v))} />
        <span class="paint-hint">Click to type; Ctrl+Enter or a click outside paints it.</span>
      </Show>
    </div>
  );
}
