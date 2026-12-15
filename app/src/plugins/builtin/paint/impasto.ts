import { clampRegion, makeCanvas, type Region } from "./raster";

export function shade(pigment: Uint8ClampedArray, height: Float32Array, width: number, angle: number) {
  const lit = pigment.slice();
  const radians = angle * Math.PI / 180;
  const lx = Math.cos(radians), ly = Math.sin(radians);
  for (let i = 0; i < height.length; i++) {
    if (!height[i]) continue;
    const dx = (i % width ? height[i - 1] : 0) - ((i + 1) % width ? height[i + 1] : 0);
    const dy = (height[i - width] ?? 0) - (height[i + width] ?? 0);
    const light = (dx * lx + dy * ly) / Math.hypot(1, dx, dy);
    for (let c = i * 4; c < i * 4 + 3; c++) lit[c] += light * (light > 0 ? 255 - lit[c] : lit[c]) * 0.8;
  }
  return lit;
}

interface Relief {
  height: Float32Array;
  pigment: Uint8ClampedArray;
  lit: Uint8ClampedArray;
}

const tile = 64;

export class Impasto {
  constructor(private readonly width: number, private readonly height: number) {}

  fits(layer: HTMLCanvasElement) {
    return layer.width === this.width && layer.height === this.height;
  }

  private tiles = new Map<number, Relief>();
  private bounds?: Region;
  private scratch?: HTMLCanvasElement;

  patch(layer: HTMLCanvasElement, area: Region | undefined, angle: number, stroke?: HTMLCanvasElement, thickness = 0, opacity = 1, lock = false,
    preview?: CanvasRenderingContext2D) {
    const box = area ?? this.bounds;
    if (!box) return;
    const r = clampRegion({ x: box.x - 2, y: box.y - 2, w: box.w + 4, h: box.h + 4 }, layer.width, layer.height);
    if (!r) return;
    const { x, y, w, h } = r;
    const patch = preview && this.scratch?.width === w && this.scratch.height === h ? this.scratch : makeCanvas(w, h);
    if (preview) this.scratch = patch;
    const ctx = patch.getContext("2d", { willReadFrequently: true })!;
    const image = layer.getContext("2d")!.getImageData(x, y, w, h);
    const original = image.data.slice();
    const paint = stroke?.getContext("2d")!.getImageData(x, y, w, h).data;
    const height = new Float32Array(w * h);
    const before = new Map<number, Relief | undefined>();
    const after = new Map<number, Relief>();
    const columns = Math.ceil(layer.width / tile);
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const u = x + i, v = y + j;
      const key = Math.floor(v / tile) * columns + Math.floor(u / tile);
      const k = (v % tile) * tile + u % tile;
      const p = j * w + i;
      const old = this.tiles.get(key);
      const amount = paint ? paint[4 * p + 3] / 255 * opacity * (lock ? image.data[4 * p + 3] / 255 : 1) : 0;
      if (!old?.height[k] && !amount) continue;
      // Ignore relief where another edit replaced the last shaded pixel.
      let same = !!old?.height[k];
      if (same && old) {
        for (let c = 0; c < 4; c++) if (old.lit[4 * k + c] !== image.data[4 * p + c]) same = false;
        if (same) for (let c = 0; c < 3; c++) image.data[4 * p + c] = old.pigment[4 * k + c];
      }
      height[p] = (same && old ? old.height[k] : 0) + thickness * amount * 2;
      if (preview) continue;
      let next = after.get(key);
      if (!next) {
        before.set(key, old);
        next = {
          height: old?.height.slice() ?? new Float32Array(tile * tile),
          pigment: old?.pigment.slice() ?? new Uint8ClampedArray(tile * tile * 4),
          lit: old?.lit.slice() ?? new Uint8ClampedArray(tile * tile * 4),
        };
        after.set(key, next);
      }
      next.height[k] = height[p];
    }
    if (!preview && !after.size) return;
    ctx.putImageData(image, 0, 0);
    if (stroke) {
      ctx.globalAlpha = opacity;
      ctx.globalCompositeOperation = lock ? "source-atop" : "source-over";
      ctx.drawImage(stroke, -x, -y);
    }
    const pigment = ctx.getImageData(0, 0, w, h);
    image.data.set(shade(pigment.data, height, w, angle));
    if (area) {
      for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
        if (x + i >= area.x - 1 && x + i <= area.x + area.w && y + j >= area.y - 1 && y + j <= area.y + area.h) continue;
        const start = 4 * (j * w + i);
        image.data.set(original.subarray(start, start + 4), start);
      }
    }
    if (preview) {
      preview.putImageData(image, x, y);
      return;
    }
    ctx.putImageData(image, 0, 0);
    const lit = ctx.getImageData(0, 0, w, h).data;
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const p = j * w + i;
      if (!height[p]) continue;
      const u = x + i, v = y + j;
      const next = after.get(Math.floor(v / tile) * columns + Math.floor(u / tile))!;
      const k = (v % tile) * tile + u % tile;
      for (let c = 0; c < 4; c++) {
        next.pigment[4 * k + c] = pigment.data[4 * p + c];
        next.lit[4 * k + c] = lit[4 * p + c];
      }
    }
    const last = this.bounds ?? r;
    const left = Math.min(last.x, x), top = Math.min(last.y, y);
    if (area) this.bounds = { x: left, y: top, w: Math.max(last.x + last.w, x + w) - left, h: Math.max(last.y + last.h, y + h) - top };
    const restore = (tiles: Map<number, Relief | undefined>) => {
      for (const [key, value] of tiles) {
        if (value) this.tiles.set(key, value);
        else this.tiles.delete(key);
      }
    };
    return { patch, r, undo: () => restore(before), redo: () => restore(after) };
  }
}
