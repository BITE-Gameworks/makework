// Selections and moving pixels. A selection is one or more outlines in the picture's pixels: painting stays inside it,
// and the move tool lifts what is inside (or the whole layer) to move, scale and turn before putting it down as one
// change.
import { clampRegion, makeCanvas, type Region } from "./raster";
import { growMask, traceMask } from "./selectMask";

type Point = { x: number; y: number };

export interface Selection {
  // Holes go around the other way than what they are in.
  loops: Point[][];
  path: Path2D;
  outlineBounds: Region;
  bounds: Region;
  // How many pixels the edge fades over; `soft` is then how much of each pixel is selected.
  feather: number;
  soft: HTMLCanvasElement | null;
}

export function selectionRegions(box: { x0: number; y0: number; x1: number; y1: number }, w: number, h: number, feather: number) {
  const outlineBounds = clampRegion(box, w, h);
  if (!outlineBounds) return null;
  const room = Math.ceil(feather * 1.5);
  const { x0, y0, x1, y1 } = box;
  const bounds = room ? clampRegion({ x0: x0 - room, y0: y0 - room, x1: x1 + room, y1: y1 + room }, w, h) : outlineBounds;
  return bounds && { outlineBounds, bounds };
}

export function selectionOf(loops: Point[][], w: number, h: number, feather = 0): Selection | null {
  const real = loops.filter((points) => points.length >= 3);
  if (!real.length) return null;
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  const path = new Path2D();
  for (const points of real) {
    points.forEach((p, i) => {
      if (i) path.lineTo(p.x, p.y);
      else path.moveTo(p.x, p.y);
      x0 = Math.min(x0, p.x);
      y0 = Math.min(y0, p.y);
      x1 = Math.max(x1, p.x);
      y1 = Math.max(y1, p.y);
    });
    path.closePath();
  }
  const regions = selectionRegions({ x0, y0, x1, y1 }, w, h, feather);
  if (!regions) return null;
  let soft: HTMLCanvasElement | null = null;
  if (feather > 0) {
    soft = makeCanvas(w, h);
    const c = soft.getContext("2d")!;
    c.filter = `blur(${feather / 2}px)`;
    c.fillStyle = "#ffffff";
    c.fill(path);
  }
  return { loops: real, path, ...regions, feather, soft };
}

// Draws the selection as it is selected: solid, with soft edges when it has them.
export function fillSelection(c: CanvasRenderingContext2D, s: Selection) {
  if (s.soft) return c.drawImage(s.soft, 0, 0);
  c.fillStyle = "#ffffff";
  c.fill(s.path);
}

export function selectionCanvas(s: Selection, w: number, h: number): HTMLCanvasElement {
  if (s.soft) return s.soft;
  const out = makeCanvas(w, h);
  fillSelection(out.getContext("2d")!, s);
  return out;
}

// The outlines as an SVG path.
export const loopsPath = (loops: Point[][]) => loops.map((points) => `M${points.map((p) => `${p.x},${p.y}`).join("L")}Z`).join("");

function bytesOf(draw: (c: CanvasRenderingContext2D) => void, w: number, h: number): Uint8Array {
  const canvas = makeCanvas(w, h);
  const c = canvas.getContext("2d", { willReadFrequently: true })!;
  c.fillStyle = "#ffffff";
  draw(c);
  const { data } = c.getImageData(0, 0, w, h);
  return Uint8Array.from({ length: w * h }, (_, i) => (data[i * 4 + 3]! >= 128 ? 1 : 0));
}

const traced = (mask: Uint8Array, w: number, h: number, feather: number) => selectionOf(traceMask(mask, w, h), w, h, feather);
export const selectionFromMask = traced;

export type SelectMode = "new" | "add" | "take" | "both";
// A selection changed by another: added to it, taken from it, or only where both are.
export function joined(s: Selection | null, by: Selection | null, mode: SelectMode, w: number, h: number): Selection | null {
  if (mode === "new" || (!s && mode !== "take")) return by;
  if (!s || !by) return mode === "both" ? null : s;
  return traced(bytesOf((c) => {
    c.fill(s.path);
    c.globalCompositeOperation = mode === "add" ? "source-over" : mode === "take" ? "destination-out" : "destination-in";
    c.fill(by.path);
  }, w, h), w, h, s.feather);
}

export const grown = (s: Selection, by: number, w: number, h: number) => traced(growMask(bytesOf((c) => c.fill(s.path), w, h), w, h, by), w, h, s.feather);
export const inverted = (s: Selection, w: number, h: number) => traced(bytesOf((c) => c.fill(s.path), w, h).map((v) => 1 - v), w, h, s.feather);

export const rectPoints = (a: Point, b: Point, pixel: boolean): Point[] => {
  const snap = (v: number, up: boolean) => (pixel ? (up ? Math.ceil(v) : Math.floor(v)) : v);
  const x0 = snap(Math.min(a.x, b.x), false);
  const y0 = snap(Math.min(a.y, b.y), false);
  const x1 = snap(Math.max(a.x, b.x), true);
  const y1 = snap(Math.max(a.y, b.y), true);
  return [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
};

// Keeps only what is inside the selection on a canvas.
export function keepInside(canvas: HTMLCanvasElement, selection: Selection | null) {
  if (!selection) return;
  const c = canvas.getContext("2d")!;
  c.save();
  c.globalCompositeOperation = "destination-in";
  fillSelection(c, selection);
  c.restore();
}

export interface Placement {
  dx: number;
  dy: number;
  sx: number;
  sy: number;
  angle: number;
}

export const unmoved = (): Placement => ({ dx: 0, dy: 0, sx: 1, sy: 1, angle: 0 });

// Pixels lifted off a layer: `source` is what moves (from `origin`), `rest` the layer without it.
export interface Floating {
  layerId: number;
  source: HTMLCanvasElement;
  origin: Region;
  rest: HTMLCanvasElement;
  loops: Point[][];
  feather: number;
  place: Placement;
}

export function lift(layerId: number, layer: HTMLCanvasElement, selection: Selection | null): Floating | null {
  const w = layer.width;
  const h = layer.height;
  const origin = selection?.bounds ?? contentBounds(layer);
  if (!origin) return null;
  const source = makeCanvas(origin.w, origin.h);
  const s = source.getContext("2d")!;
  s.translate(-origin.x, -origin.y);
  if (selection && !selection.soft) s.clip(selection.path);
  s.drawImage(layer, 0, 0);
  if (selection?.soft) {
    s.globalCompositeOperation = "destination-in";
    s.drawImage(selection.soft, 0, 0);
  }
  const rest = makeCanvas(w, h);
  const r = rest.getContext("2d")!;
  r.drawImage(layer, 0, 0);
  r.globalCompositeOperation = "destination-out";
  if (selection) fillSelection(r, selection);
  else r.fillRect(origin.x, origin.y, origin.w, origin.h);
  const loops = selection?.loops ?? [[
    { x: origin.x, y: origin.y }, { x: origin.x + origin.w, y: origin.y }, { x: origin.x + origin.w, y: origin.y + origin.h }, { x: origin.x, y: origin.y + origin.h },
  ]];
  return { layerId, source, origin, rest, loops, feather: selection?.feather ?? 0, place: unmoved() };
}

// Where a point of the lifted pixels lands: scaled and turned about their center, then moved.
export function placed(f: Floating, p: Point, place = f.place): Point {
  const cx = f.origin.x + f.origin.w / 2;
  const cy = f.origin.y + f.origin.h / 2;
  const x = (p.x - cx) * place.sx;
  const y = (p.y - cy) * place.sy;
  const cos = Math.cos(place.angle);
  const sin = Math.sin(place.angle);
  return { x: cx + place.dx + x * cos - y * sin, y: cy + place.dy + x * sin + y * cos };
}

export const corners = (f: Floating): Point[] => {
  const o = f.origin;
  return [{ x: o.x, y: o.y }, { x: o.x + o.w, y: o.y }, { x: o.x + o.w, y: o.y + o.h }, { x: o.x, y: o.y + o.h }].map((p) => placed(f, p));
};

// The layer with the lifted pixels where they are now.
export function drawFloating(f: Floating, out: HTMLCanvasElement, smooth: boolean) {
  const c = out.getContext("2d")!;
  c.save();
  c.globalCompositeOperation = "copy";
  c.drawImage(f.rest, 0, 0);
  c.globalCompositeOperation = "source-over";
  c.imageSmoothingEnabled = smooth;
  const { dx, dy, sx, sy, angle } = f.place;
  c.translate(f.origin.x + f.origin.w / 2 + dx, f.origin.y + f.origin.h / 2 + dy);
  c.rotate(angle);
  c.scale(sx, sy);
  c.drawImage(f.source, -f.origin.w / 2, -f.origin.h / 2);
  c.restore();
}

// The part of the layer a placement changes: where the pixels were and where they are.
export function changedRegion(f: Floating, w: number, h: number): Region | null {
  const points = [...corners(f), { x: f.origin.x, y: f.origin.y }, { x: f.origin.x + f.origin.w, y: f.origin.y + f.origin.h }];
  const x0 = Math.floor(Math.min(...points.map((p) => p.x))) - 1;
  const y0 = Math.floor(Math.min(...points.map((p) => p.y))) - 1;
  const x1 = Math.ceil(Math.max(...points.map((p) => p.x))) + 1;
  const y1 = Math.ceil(Math.max(...points.map((p) => p.y))) + 1;
  return clampRegion({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 }, w, h);
}

export function crop(canvas: HTMLCanvasElement, r: Region): HTMLCanvasElement {
  const out = makeCanvas(r.w, r.h);
  out.getContext("2d")!.drawImage(canvas, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
  return out;
}

// The smallest rectangle around a layer's painted pixels.
export function contentBounds(layer: HTMLCanvasElement): Region | null {
  const { width: w, height: h } = layer;
  const data = layer.getContext("2d")!.getImageData(0, 0, w, h).data;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (!data[(y * w + x) * 4 + 3]) continue;
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}
