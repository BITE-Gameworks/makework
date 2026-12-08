// A project's pixels on this device: each layer's base image with its strokes painted on, kept up to date as
// strokes arrive (anyone's, in painting order), and the strokes this member paints, sent as patches.
import type { PluginClient } from "../../../api/client";
import { lineCells } from "./brushes";
import type { PaintContent } from "./content";
import { addStroke, bakeLayer } from "./data";
import { loadProject, pixelSize, strokeOrder, type Layer, type PaintFile, type Stroke, type StrokeMode } from "./model";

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

// The stroke being painted, shown on its layer before it is committed.
export interface Preview {
  layerId: number;
  buffer: HTMLCanvasElement;
  // replace: the buffer is the whole layer as it will be (moved pixels, smudging).
  mode: "over" | "erase" | "replace";
  opacity: number;
  alphaLock: boolean;
}

export const compositeOp = (blend: string): GlobalCompositeOperation => (blend === "normal" ? "source-over" : (blend as GlobalCompositeOperation));

export class PaintDoc {
  private states = new Map<number, LayerState>();
  private pending = new Set<string>();
  private queue: Promise<unknown> = Promise.resolve();
  // Called after this device changed a layer's pixels.
  onEdit: (() => void) | null = null;
  private scratch = makeCanvas(1, 1);
  layers: Layer[] = [];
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
  sync(file: PaintFile, layers: Layer[], strokes: Stroke[]): Promise<void> {
    const run = this.queue.then(() => this.apply(file, layers, strokes)).catch((e) => console.warn("Paint layers not loaded:", e));
    this.queue = run;
    return run;
  }

  private async apply(file: PaintFile, layers: Layer[], strokes: Stroke[]) {
    const size = pixelSize(file);
    const resized = size.w !== this.w || size.h !== this.h;
    this.file = file;
    this.w = size.w;
    this.h = size.h;
    if (resized) this.states.clear();
    this.layers = layers;
    for (const id of [...this.states.keys()]) if (!layers.some((l) => l.id === id)) this.states.delete(id);
    for (const layer of layers) {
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

  // Draws the visible layers (and `preview`, the stroke being painted) into `ctx`, sized w x h.
  composite(ctx: CanvasRenderingContext2D, preview?: Preview | null, withBackground = true) {
    ctx.save();
    ctx.globalCompositeOperation = "copy";
    ctx.globalAlpha = 1;
    if (withBackground && this.file.background) {
      ctx.fillStyle = this.file.background;
      ctx.fillRect(0, 0, this.w, this.h);
    } else ctx.clearRect(0, 0, this.w, this.h);
    ctx.restore();
    for (const layer of this.layers) {
      const state = this.states.get(layer.id);
      if (!layer.visible || !state) continue;
      let source: HTMLCanvasElement = state.canvas;
      if (preview && preview.layerId === layer.id) {
        source = this.withPreview(state.canvas, preview);
      }
      ctx.save();
      ctx.globalAlpha = layer.opacity;
      ctx.globalCompositeOperation = compositeOp(layer.blend);
      ctx.drawImage(source, 0, 0);
      ctx.restore();
    }
  }

  private withPreview(layer: HTMLCanvasElement, p: Preview): HTMLCanvasElement {
    if (p.mode === "replace") return p.buffer;
    if (this.scratch.width !== this.w || this.scratch.height !== this.h) this.scratch = makeCanvas(this.w, this.h);
    const ctx = context(this.scratch);
    ctx.save();
    ctx.globalCompositeOperation = "copy";
    ctx.drawImage(layer, 0, 0);
    ctx.globalCompositeOperation = p.mode === "erase" ? "destination-out" : p.alphaLock ? "source-atop" : "source-over";
    ctx.globalAlpha = p.opacity;
    ctx.drawImage(p.buffer, 0, 0);
    ctx.restore();
    return this.scratch;
  }

  // The color under a pixel: the visible picture, or one layer.
  colorAt(x: number, y: number, layerId?: number): { color: string; alpha: number } | null {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return null;
    let data: Uint8ClampedArray;
    if (layerId !== undefined) {
      const c = this.pixels(layerId);
      if (!c) return null;
      data = context(c).getImageData(x, y, 1, 1).data;
    } else {
      const c = makeCanvas(1, 1);
      const ctx = context(c);
      ctx.translate(-x, -y);
      this.composite(ctx as unknown as CanvasRenderingContext2D);
      data = ctx.getImageData(0, 0, 1, 1).data;
    }
    return { color: `#${[data[0], data[1], data[2]].map((v) => v.toString(16).padStart(2, "0")).join("")}`, alpha: data[3] / 255 };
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
    const blob = await pngBlob(patch);
    const data = blob.size > inlineLimit
      ? await this.content.store(blob, "stroke.png")
      : await blobBase64(blob);
    await this.post(layerId, r, mode, data);
    return data;
  }

  private async resend(layerId: number, data: string, patch: HTMLCanvasElement, r: Region, mode: StrokeMode) {
    const state = this.states.get(layerId);
    if (state) drawPatch(context(state.canvas), patch, r.x, r.y, r.w, r.h, mode);
    this.changed();
    await this.post(layerId, r, mode, data);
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

  // A layer's pixels saved as a base image (a copy of a layer, merging layers).
  upload(c: HTMLCanvasElement) {
    return uploadPng(c, "layer.png", this.content);
  }

  // The layers drawn into new pixels for a new size: resampled (the picture scales), or placed at `offset` on a
  // canvas of the new size (cropped or extended).
  async resized(target: { w: number; h: number }, how: "resample" | "canvas", offset = { x: 0, y: 0 }) {
    await this.queue;
    return Promise.all(this.layers.map(async (layer) => {
      const state = this.states.get(layer.id);
      const c = makeCanvas(target.w, target.h);
      const ctx = context(c);
      if (state) {
        ctx.imageSmoothingEnabled = !this.file.pixelArt;
        ctx.imageSmoothingQuality = "high";
        if (how === "resample") ctx.drawImage(state.canvas, 0, 0, target.w, target.h);
        else ctx.drawImage(state.canvas, offset.x, offset.y);
      }
      return { id: layer.id, hash: await uploadPng(c, "layer.png", this.content) };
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
  o: { color: string; fill: boolean; outline: boolean; width: number; pixel: boolean }): Region {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  const w = Math.abs(b.x - a.x);
  const h = Math.abs(b.y - a.y);
  const pad = o.width + 2;
  const bounds = { x: x - pad, y: y - pad, w: w + pad * 2, h: h + pad * 2 };
  ctx.save();
  ctx.fillStyle = o.color;
  ctx.strokeStyle = o.color;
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
    if (kind === "rect") path.rect(x, y, w, h);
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
