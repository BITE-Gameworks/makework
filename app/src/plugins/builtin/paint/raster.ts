// A project's pixels on this device: each layer's base image with its strokes painted on, kept up to date as
// strokes arrive (anyone's, in painting order), and the strokes this member paints, sent as patches.
import type { PluginClient } from "../../../api/client";
import { lineCells } from "./brushes";
import type { PaintContent } from "./content";
import { addStroke, bakeLayer, type LayerValues } from "./data";
import { clipRuns, maskOf, siblingsIn } from "./layerTree";
import { loadProject, pixelSize, strokeOrder, type Layer, type PaintFile, type Stroke, type StrokeMode } from "./model";
import { parseObject, refitted } from "./objects";

// Patches bigger than this go to content storage instead of the row.
const inlineLimit = 200_000;
// A layer with more strokes than this is baked into a new base image by the next member who paints on it.
const bakeAfter = 48;

export const makeCanvas = (w: number, h: number): HTMLCanvasElement => Object.assign(document.createElement("canvas"), { width: w, height: h });
const context = (c: HTMLCanvasElement) => c.getContext("2d", { willReadFrequently: true })!;

export function pngBlob(c: HTMLCanvasElement): Promise<Blob> {
  return new Promise((done, fail) => c.toBlob((b) => (b ? done(b) : fail(new Error("The image couldn't be encoded."))), "image/png"));
}

async function blobBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

export async function uploadPng(c: HTMLCanvasElement, name: string, content: PaintContent): Promise<string> {
  return content.store(await pngBlob(c), name);
}

async function decode(data: string, content: PaintContent): Promise<ImageBitmap | null> {
  if (!data) return null;
  const blob = data.startsWith("mwc:") ? await content.read(data)
    : new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type: "image/png" });
  return blob && createImageBitmap(blob);
}

export function drawPatch(ctx: CanvasRenderingContext2D, image: CanvasImageSource, x: number, y: number, w: number, h: number, mode: StrokeMode) {
  ctx.save();
  if (mode === "copy") ctx.clearRect(x, y, w, h);
  ctx.globalCompositeOperation = mode === "erase" ? "destination-out" : "source-over";
  ctx.drawImage(image, x, y);
  ctx.restore();
}

interface LayerState {
  canvas: HTMLCanvasElement;
  base: string;
  applied: Stroke[];
}

export interface Region { x: number; y: number; w: number; h: number }

// A preview's layer when it will get one of its own: it shows over the whole picture.
export const newLayer = -1;

// The stroke being painted, shown on its layer before it is committed.
export interface Preview {
  layerId: number;
  buffer: HTMLCanvasElement;
  // replace: the buffer is the whole layer as it will be (moved pixels, smudging).
  mode: "over" | "erase" | "replace";
  opacity: number;
  alphaLock: boolean;
  // Shows the change only where this has paint, as much as it has (a selection).
  within?: HTMLCanvasElement | null;
  shade?: (ctx: CanvasRenderingContext2D, layer: HTMLCanvasElement, stroke: HTMLCanvasElement) => void;
}

const sized = (c: HTMLCanvasElement, w: number, h: number) => (c.width === w && c.height === h ? c : makeCanvas(w, h));
function inside(source: HTMLCanvasElement, mask: HTMLCanvasElement, out: HTMLCanvasElement): HTMLCanvasElement {
  const ctx = context(out);
  ctx.save();
  ctx.globalCompositeOperation = "copy";
  ctx.drawImage(source, 0, 0);
  ctx.globalCompositeOperation = "destination-in";
  ctx.drawImage(mask, 0, 0);
  ctx.restore();
  return out;
}

export const compositeOp = (blend: string): GlobalCompositeOperation => (blend === "normal" ? "source-over" : (blend as GlobalCompositeOperation));

export class PaintDoc {
  private states = new Map<number, LayerState>();
  private pending = new Set<string>();
  private writes: Promise<unknown> = Promise.resolve();
  private queue: Promise<unknown> = Promise.resolve();
  // Called after this device changed a layer's pixels.
  onEdit: (() => void) | null = null;
  private scratch = makeCanvas(1, 1);
  private inner = makeCanvas(1, 1);
  private temps: HTMLCanvasElement[] = [];
  private usedTemps = 0;
  layers: Layer[] = [];
  // Kept in rasterized groups: loaded, so going back and resizing work, but not drawn.
  stored: Layer[] = [];
  w: number;
  h: number;

  constructor(private readonly api: PluginClient, readonly content: PaintContent, public file: PaintFile, private readonly changed: () => void) {
    ({ w: this.w, h: this.h } = pixelSize(file));
  }

  // The strokes painted on a layer since its base image.
  strokeIds(layerId: number): number[] {
    return this.states.get(layerId)?.applied.map((s) => s.id) ?? [];
  }

  pixels(layerId: number): HTMLCanvasElement | null {
    return this.states.get(layerId)?.canvas ?? null;
  }

  // Brings the layers up to date with the rows; runs one at a time.
  sync(file: PaintFile, layers: Layer[], strokes: Stroke[], stored: Layer[] = []): Promise<void> {
    const run = this.queue.then(() => this.apply(file, layers, strokes, stored)).catch((e) => console.warn("Paint layers not loaded:", e));
    this.queue = run;
    return run;
  }

  private async apply(file: PaintFile, layers: Layer[], strokes: Stroke[], stored: Layer[]) {
    const size = pixelSize(file);
    const resized = size.w !== this.w || size.h !== this.h;
    this.file = file;
    this.w = size.w;
    this.h = size.h;
    if (resized) this.states.clear();
    this.layers = layers;
    this.stored = stored;
    const all = [...layers, ...stored];
    for (const id of [...this.states.keys()]) if (!all.some((l) => l.id === id)) this.states.delete(id);
    for (const layer of all) {
      if (layer.kind === "group") continue;
      const mine = strokes.filter((s) => s.layerId === layer.id);
      let state = this.states.get(layer.id);
      const appliedIds = new Set(state?.applied.map((s) => s.id));
      const gone = state?.applied.some((s) => !mine.some((m) => m.id === s.id));
      const fresh = mine.filter((s) => !appliedIds.has(s.id));
      const last = state?.applied[state.applied.length - 1];
      const inOrder = !last || fresh.every((s) => strokeOrder(last, s) < 0);
      if (!state || state.base !== layer.hash || gone || !inOrder) {
        const canvas = makeCanvas(this.w, this.h);
        const base = await decode(layer.hash, this.content);
        if (base) context(canvas).drawImage(base, 0, 0);
        state = { canvas, base: layer.hash, applied: [] };
        for (const s of mine) await this.paintStroke(state, s, false);
        this.states.set(layer.id, state);
      } else for (const s of fresh) await this.paintStroke(state, s, true);
    }
    this.changed();
  }

  private async paintStroke(state: LayerState, s: Stroke, skipPending: boolean) {
    state.applied.push(s);
    if (skipPending && this.pending.delete(s.data)) return;
    const image = await decode(s.data, this.content);
    if (image) drawPatch(context(state.canvas), image, s.x, s.y, s.w, s.h, s.mode);
  }

  // Draws the visible layers (and `preview`, the stroke being painted) into `ctx`, sized w x h. `shows` picks the
  // layers outside groups instead; what is clipped to one or in a group shows with it.
  composite(ctx: CanvasRenderingContext2D, preview?: Preview | null, withBackground = true, shows: (layer: Layer) => boolean = (l) => l.visible) {
    ctx.save();
    ctx.globalCompositeOperation = "copy";
    ctx.globalAlpha = 1;
    if (withBackground && this.file.background) {
      ctx.fillStyle = this.file.background;
      ctx.fillRect(0, 0, this.w, this.h);
    } else ctx.clearRect(0, 0, this.w, this.h);
    ctx.restore();
    this.drawInside(ctx, null, preview ?? null, shows);
    if (preview?.layerId !== newLayer) return;
    ctx.save();
    ctx.globalAlpha = preview.opacity;
    ctx.drawImage(preview.buffer, 0, 0);
    ctx.restore();
  }

  private drawInside(ctx: CanvasRenderingContext2D, parentId: number | null, preview: Preview | null, shows: (layer: Layer) => boolean) {
    for (const { base, clipped } of clipRuns(siblingsIn(this.layers, parentId))) {
      if (!shows(base)) continue;
      const inUse = this.usedTemps;
      const source = this.withClipped(base, clipped.filter((l) => l.visible), preview);
      if (source) {
        ctx.save();
        ctx.globalAlpha = base.opacity;
        ctx.globalCompositeOperation = compositeOp(base.blend);
        ctx.drawImage(source, 0, 0);
        ctx.restore();
      }
      this.usedTemps = inUse;
    }
  }

  // A layer's own look, or a group's: masked, without its opacity and blend.
  private look(l: Layer, preview: Preview | null, masked = true): HTMLCanvasElement | null {
    const own = (id: number) => {
      const pixels = this.states.get(id)?.canvas;
      return pixels && preview?.layerId === id ? this.withPreview(pixels, preview) : pixels;
    };
    let source: HTMLCanvasElement | undefined;
    if (l.kind === "group") {
      const inside = this.temp();
      this.drawInside(inside, l.id, preview, (x) => x.visible);
      source = inside.canvas;
    } else source = own(l.id);
    const mask = masked ? maskOf(this.layers, l.id) : undefined;
    const shown = mask?.visible ? own(mask.id) : undefined;
    if (!source || !shown) return source ?? null;
    const c = this.temp();
    c.drawImage(source, 0, 0);
    c.globalCompositeOperation = "destination-in";
    c.drawImage(shown, 0, 0);
    return c.canvas;
  }

  private withClipped(base: Layer, clipped: Layer[], preview: Preview | null): HTMLCanvasElement | null {
    const source = this.look(base, preview);
    if (!source || !clipped.length) return source;
    const out = this.temp();
    out.drawImage(source, 0, 0);
    for (const l of clipped) {
      const inUse = this.usedTemps;
      let piece = this.look(l, preview);
      if (!piece) continue;
      out.globalAlpha = l.opacity;
      out.globalCompositeOperation = "source-atop";
      if (l.blend !== "normal") {
        // Blends paint outside what is below too, so the piece is cut to it first.
        const cut = this.temp();
        cut.drawImage(piece, 0, 0);
        cut.globalCompositeOperation = "destination-in";
        cut.drawImage(source, 0, 0);
        piece = cut.canvas;
        out.globalCompositeOperation = compositeOp(l.blend);
      }
      out.drawImage(piece, 0, 0);
      this.usedTemps = inUse;
    }
    return out.canvas;
  }

  // A layer with its mask (unless left out), or a whole group, as one picture.
  flat(layerId: number, masked = true): HTMLCanvasElement | null {
    const layer = this.layers.find((l) => l.id === layerId);
    const inUse = this.usedTemps;
    const source = layer && this.look(layer, null, masked);
    this.usedTemps = inUse;
    if (!source) return null;
    const out = makeCanvas(this.w, this.h);
    context(out).drawImage(source, 0, 0);
    return out;
  }

  // Clear canvases the picture's size, kept between drawings: those from `usedTemps` on are free.
  private temp(): CanvasRenderingContext2D {
    const i = this.usedTemps++;
    let c = this.temps[i];
    if (!c || c.width !== this.w || c.height !== this.h) c = this.temps[i] = makeCanvas(this.w, this.h);
    const ctx = c.getContext("2d")!;
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
    ctx.clearRect(0, 0, this.w, this.h);
    return ctx;
  }

  private withPreview(layer: HTMLCanvasElement, p: Preview): HTMLCanvasElement {
    if (p.mode === "replace") return p.within ? this.mixed(layer, p.buffer, p.within) : p.buffer;
    this.scratch = sized(this.scratch, this.w, this.h);
    const ctx = context(this.scratch);
    ctx.save();
    ctx.globalCompositeOperation = "copy";
    ctx.drawImage(layer, 0, 0);
    ctx.globalCompositeOperation = p.mode === "erase" ? "destination-out" : p.alphaLock ? "source-atop" : "source-over";
    ctx.globalAlpha = p.opacity;
    const stroke = p.within ? inside(p.buffer, p.within, (this.inner = sized(this.inner, this.w, this.h))) : p.buffer;
    if (!p.shade) ctx.drawImage(stroke, 0, 0);
    ctx.restore();
    p.shade?.(ctx, layer, stroke);
    return this.scratch;
  }

  // `changed` where the mask is, `layer` elsewhere, and in between where it is soft. Good until the next drawing.
  mixed(layer: HTMLCanvasElement, changed: HTMLCanvasElement, mask: HTMLCanvasElement): HTMLCanvasElement {
    this.scratch = sized(this.scratch, this.w, this.h);
    const ctx = context(this.scratch);
    ctx.save();
    ctx.globalCompositeOperation = "copy";
    ctx.drawImage(layer, 0, 0);
    ctx.globalCompositeOperation = "destination-out";
    ctx.drawImage(mask, 0, 0);
    // "lighter" adds the two parts up, so what both hold fully stays as it was.
    ctx.globalCompositeOperation = "lighter";
    ctx.drawImage(inside(changed, mask, (this.inner = sized(this.inner, this.w, this.h))), 0, 0);
    ctx.restore();
    return this.scratch;
  }

  // The color under a pixel: the visible picture, or one layer.
  // `around` averages the pixels that many away on each side too.
  colorAt(x: number, y: number, layerId?: number, shows?: (layer: Layer) => boolean, around = 0): { color: string; alpha: number } | null {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return null;
    const side = around * 2 + 1;
    let data: Uint8ClampedArray;
    if (layerId !== undefined) {
      const c = this.pixels(layerId);
      if (!c) return null;
      data = context(c).getImageData(x - around, y - around, side, side).data;
    } else {
      const c = makeCanvas(side, side);
      const ctx = context(c);
      ctx.translate(around - x, around - y);
      this.composite(ctx, null, true, shows);
      data = ctx.getImageData(0, 0, side, side).data;
    }
    const sum = [0, 0, 0, 0];
    for (let i = 0; i < data.length; i += 4) {
      for (let k = 0; k < 3; k++) sum[k]! += data[i + k]! * data[i + 3]!;
      sum[3]! += data[i + 3]!;
    }
    const alpha = sum[3]! / (side * side * 255);
    return { color: `#${sum.slice(0, 3).map((v) => Math.round(sum[3] ? v / sum[3]! : 0).toString(16).padStart(2, "0")).join("")}`, alpha };
  }

  // Puts the stroke in `buffer` (its `dirty` part) on the layer and sends it. Returns undo and redo for it.
  async commit(layerId: number, buffer: HTMLCanvasElement, dirty: Region, mode: "over" | "erase", opacity: number, alphaLock: boolean) {
    const state = this.states.get(layerId);
    const r = clampRegion(dirty, this.w, this.h);
    if (!state || !r) return null;
    const layerCtx = context(state.canvas);
    const before = layerCtx.getImageData(r.x, r.y, r.w, r.h);
    const patch = makeCanvas(r.w, r.h);
    const pctx = context(patch);
    let patchMode: StrokeMode = mode;
    if (alphaLock && mode === "over") {
      pctx.putImageData(before, 0, 0);
      pctx.globalCompositeOperation = "source-atop";
      patchMode = "copy";
    }
    pctx.globalAlpha = opacity;
    pctx.drawImage(buffer, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
    const data = await this.send(layerId, patch, r, patchMode);
    const undoPatch = makeCanvas(r.w, r.h);
    context(undoPatch).putImageData(before, 0, 0);
    return {
      undo: () => this.send(layerId, undoPatch, r, "copy"),
      redo: () => this.resend(layerId, data, patch, r, patchMode),
    };
  }

  // Replaces a region of a layer with `pixels` (a pasted image, a filter); returns undo and redo.
  async replace(layerId: number, pixels: HTMLCanvasElement, at: { x: number; y: number }) {
    const state = this.states.get(layerId);
    const r = clampRegion({ x: at.x, y: at.y, w: pixels.width, h: pixels.height }, this.w, this.h);
    if (!state || !r) return null;
    const before = makeCanvas(r.w, r.h);
    context(before).drawImage(state.canvas, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
    const patch = makeCanvas(r.w, r.h);
    context(patch).drawImage(pixels, at.x - r.x, at.y - r.y);
    const data = await this.send(layerId, patch, r, "copy");
    return { undo: () => this.send(layerId, before, r, "copy"), redo: () => this.resend(layerId, data, patch, r, "copy") };
  }

  private async send(layerId: number, patch: HTMLCanvasElement, r: Region, mode: StrokeMode): Promise<string> {
    const state = this.states.get(layerId);
    if (state) drawPatch(context(state.canvas), patch, r.x, r.y, r.w, r.h, mode);
    this.changed();
    const write = this.writes.then(async () => {
      const blob = await pngBlob(patch);
      const data = blob.size > inlineLimit
        ? await this.content.store(blob, "stroke.png")
        : await blobBase64(blob);
      await this.post(layerId, r, mode, data);
      return data;
    });
    this.writes = write.catch(() => undefined);
    return write;
  }

  private async resend(layerId: number, data: string, patch: HTMLCanvasElement, r: Region, mode: StrokeMode) {
    const state = this.states.get(layerId);
    if (state) drawPatch(context(state.canvas), patch, r.x, r.y, r.w, r.h, mode);
    this.changed();
    const write = this.writes.then(() => this.post(layerId, r, mode, data));
    this.writes = write.catch(() => undefined);
    await write;
  }

  private async post(layerId: number, r: Region, mode: StrokeMode, data: string) {
    this.pending.add(data);
    try {
      await addStroke(this.api, { channelId: this.file.channelId, fileId: this.file.id, layerId }, r, mode, data);
    } catch (e) {
      this.pending.delete(data);
      throw e;
    }
    this.onEdit?.();
    const state = this.states.get(layerId);
    if (state && state.applied.length >= bakeAfter) void this.bake(layerId);
  }

  // Saves the layer as a new base image without its strokes.
  async bake(layerId: number) {
    await this.queue;
    const state = this.states.get(layerId);
    if (!state || state.applied.length === 0) return;
    const ids = state.applied.map((s) => s.id);
    const hash = await uploadPng(state.canvas, "layer.png", this.content);
    state.base = hash;
    state.applied = [];
    await bakeLayer(this.api, layerId, hash, ids);
  }

  // The content a layer's pixels are saved as, saving them first when something was painted since.
  async savedPixels(layerId: number): Promise<string> {
    const state = this.states.get(layerId);
    if (!state) return "";
    return state.applied.length ? this.upload(state.canvas) : state.base;
  }

  // Gives a layer all new pixels, shown at once, with what else changes about it. Returns what they are saved as.
  async setPixels(layerId: number, pixels: HTMLCanvasElement, values: LayerValues = {}): Promise<string> {
    const state = this.states.get(layerId);
    if (state) state.canvas = pixels;
    this.changed();
    const hash = await this.upload(pixels);
    const strokes = this.strokeIds(layerId);
    if (state) Object.assign(state, { base: hash, applied: [] });
    await bakeLayer(this.api, layerId, hash, strokes, values);
    this.onEdit?.();
    return hash;
  }

  // A layer's pixels saved as a base image (a copy of a layer, merging layers).
  upload(c: HTMLCanvasElement) {
    return uploadPng(c, "layer.png", this.content);
  }

  // The layers drawn into new pixels for a new size: resampled (the picture scales), or placed at `offset` on a
  // canvas of the new size (cropped or extended).
  async resized(target: { w: number; h: number }, how: "resample" | "canvas", offset = { x: 0, y: 0 }) {
    await this.queue;
    const scale = how === "resample" ? { x: target.w / this.w, y: target.h / this.h } : { x: 1, y: 1 };
    return Promise.all([...this.layers, ...this.stored].filter((l) => l.kind !== "group").map(async (layer) => {
      const state = this.states.get(layer.id);
      const c = makeCanvas(target.w, target.h);
      const ctx = context(c);
      if (state) {
        ctx.imageSmoothingEnabled = !this.file.pixelArt;
        ctx.imageSmoothingQuality = "high";
        if (how === "resample") ctx.drawImage(state.canvas, 0, 0, target.w, target.h);
        else {
          // A mask shows what it masks in the new room around it.
          if (layer.kind === "mask") {
            ctx.fillRect(0, 0, target.w, target.h);
            ctx.clearRect(offset.x, offset.y, state.canvas.width, state.canvas.height);
          }
          ctx.drawImage(state.canvas, offset.x, offset.y);
        }
      }
      const object = parseObject(layer.object);
      return {
        id: layer.id, hash: await uploadPng(c, "layer.png", this.content),
        ...(object ? { object: JSON.stringify(refitted(object, scale, how === "canvas" ? offset : { x: 0, y: 0 })) } : {}),
      };
    }));
  }

  // The picture as a PNG, with or without its background.
  async png(withBackground = true): Promise<Blob> {
    await this.queue;
    const c = makeCanvas(this.w, this.h);
    this.composite(context(c), null, withBackground);
    return pngBlob(c);
  }
}

export function clampRegion(r: Region | { x0: number; y0: number; x1: number; y1: number }, w: number, h: number): Region | null {
  const box = "x0" in r ? { x: r.x0, y: r.y0, w: r.x1 - r.x0, h: r.y1 - r.y0 } : r;
  const x0 = Math.max(0, Math.floor(box.x));
  const y0 = Math.max(0, Math.floor(box.y));
  const x1 = Math.min(w, Math.ceil(box.x + box.w));
  const y1 = Math.min(h, Math.ceil(box.y + box.h));
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
}

// The pixels a bucket fill reaches from (x, y): those within `tolerance` (0..255) of its color, touching it.
export function floodMask(data: Uint8ClampedArray, w: number, h: number, x: number, y: number, tolerance: number, contiguous = true): { mask: Uint8Array; bounds: Region } | null {
  if (x < 0 || y < 0 || x >= w || y >= h) return null;
  const start = (y * w + x) * 4;
  const target = [data[start], data[start + 1], data[start + 2], data[start + 3]];
  const near = (i: number) => {
    const p = i * 4;
    return Math.max(Math.abs(data[p] - target[0]), Math.abs(data[p + 1] - target[1]), Math.abs(data[p + 2] - target[2]), Math.abs(data[p + 3] - target[3])) <= tolerance;
  };
  const mask = new Uint8Array(w * h);
  let [x0, y0, x1, y1] = [x, y, x, y];
  const mark = (i: number) => {
    mask[i] = 1;
    const px = i % w;
    const py = (i - px) / w;
    if (px < x0) x0 = px;
    if (px > x1) x1 = px;
    if (py < y0) y0 = py;
    if (py > y1) y1 = py;
  };
  if (!contiguous) {
    for (let i = 0; i < w * h; i++) if (near(i)) mark(i);
  } else {
    const stack = [y * w + x];
    while (stack.length) {
      const i = stack.pop()!;
      if (mask[i] || !near(i)) continue;
      // Scan left and right along the row, then queue the rows above and below.
      const row = Math.floor(i / w);
      let l = i;
      let r = i;
      while (l % w > 0 && !mask[l - 1] && near(l - 1)) l--;
      while (r % w < w - 1 && !mask[r + 1] && near(r + 1)) r++;
      for (let j = l; j <= r; j++) {
        mark(j);
        if (row > 0 && !mask[j - w]) stack.push(j - w);
        if (row < h - 1 && !mask[j + w]) stack.push(j + w);
      }
    }
  }
  return { mask, bounds: { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 } };
}

export type ShapeKind = "line" | "rect" | "ellipse";

// Draws a shape from `a` to `b` into a stroke buffer: filled and/or outlined, smooth, or in whole pixels.
export function drawShape(ctx: CanvasRenderingContext2D, kind: ShapeKind, a: { x: number; y: number }, b: { x: number; y: number },
  o: { color: string; fill: boolean; outline: boolean; width: number; pixel: boolean; corners?: number; outlineColor?: string }): Region {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  const w = Math.abs(b.x - a.x);
  const h = Math.abs(b.y - a.y);
  const pad = o.width + 2;
  const bounds = { x: x - pad, y: y - pad, w: w + pad * 2, h: h + pad * 2 };
  ctx.save();
  ctx.fillStyle = o.color;
  ctx.strokeStyle = o.outlineColor ?? o.color;
  ctx.lineWidth = Math.max(1, o.width);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  if (kind === "line" && o.pixel) {
    const n = Math.max(1, Math.round(o.width));
    const half = Math.floor(n / 2);
    for (const c of lineCells(Math.floor(a.x), Math.floor(a.y), Math.floor(b.x), Math.floor(b.y))) ctx.fillRect(c.x - half, c.y - half, n, n);
  } else if (kind === "line") {
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  } else {
    const path = new Path2D();
    if (kind === "rect") path.roundRect(x, y, w, h, o.corners ?? 0);
    else path.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
    if (o.fill) ctx.fill(path);
    if (o.outline) {
      // Inside the shape's edge, like design's default.
      ctx.save();
      ctx.clip(path);
      ctx.lineWidth = Math.max(1, o.width) * 2;
      ctx.stroke(path);
      ctx.restore();
    }
  }
  ctx.restore();
  if (o.pixel) hardenAlpha(ctx, bounds);
  return bounds;
}

// Pixel art keeps every pixel fully painted or empty.
export function hardenAlpha(ctx: CanvasRenderingContext2D, r: Region) {
  const c = clampRegion(r, ctx.canvas.width, ctx.canvas.height);
  if (!c) return;
  const img = ctx.getImageData(c.x, c.y, c.w, c.h);
  for (let i = 3; i < img.data.length; i += 4) img.data[i] = img.data[i] >= 128 ? 255 : 0;
  ctx.putImageData(img, c.x, c.y);
}

// A picture drawn outside its editor (for exports and agents): its layers and strokes as they are now.
export async function renderPicture(api: PluginClient, content: PaintContent, file: PaintFile, withBackground = true): Promise<Blob> {
  const doc = new PaintDoc(api, content, file, () => {});
  const { layers, strokes } = await loadProject(api, file.id);
  await doc.sync(file, layers, strokes);
  return doc.png(withBackground);
}
