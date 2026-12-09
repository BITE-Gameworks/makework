// Selections and moving pixels. A selection is an outline in the picture's pixels: painting stays inside it, and the
// move tool lifts what is inside (or the whole layer) to move, scale and turn before putting it down as one change.
import { clampRegion, makeCanvas, type Region } from "./raster";

type Point = { x: number; y: number };

export interface Selection {
  points: Point[];
  path: Path2D;
  bounds: Region;
}

export function selectionOf(points: Point[], w: number, h: number): Selection | null {
  if (points.length < 3) return null;
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const x0 = Math.floor(Math.min(...xs));
  const y0 = Math.floor(Math.min(...ys));
  const bounds = clampRegion({ x: x0, y: y0, w: Math.ceil(Math.max(...xs)) - x0, h: Math.ceil(Math.max(...ys)) - y0 }, w, h);
  if (!bounds) return null;
  const path = new Path2D();
  points.forEach((p, i) => (i ? path.lineTo(p.x, p.y) : path.moveTo(p.x, p.y)));
  path.closePath();
  return { points, path, bounds };
}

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
  c.fill(selection.path);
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
  outline: Point[];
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
  if (selection) s.clip(selection.path);
  s.drawImage(layer, 0, 0);
  const rest = makeCanvas(w, h);
  const r = rest.getContext("2d")!;
  r.drawImage(layer, 0, 0);
  r.globalCompositeOperation = "destination-out";
  if (selection) r.fill(selection.path);
  else r.fillRect(origin.x, origin.y, origin.w, origin.h);
  const outline = selection?.points ?? [
    { x: origin.x, y: origin.y }, { x: origin.x + origin.w, y: origin.y }, { x: origin.x + origin.w, y: origin.y + origin.h }, { x: origin.x, y: origin.y + origin.h },
  ];
  return { layerId, source, origin, rest, outline, place: unmoved() };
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
