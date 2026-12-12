// Text and shapes kept as what they are, not as pixels: a layer with one is drawn from it, so it can still be edited.
// Each sits in a box: its top left corner before turning, its size, and turned and flipped about its middle.
import { placements, unchanged, type Matrix } from "./symmetry";
import { hardenAlpha, drawShape, makeCanvas, type Region, type ShapeKind } from "./raster";
import { noEffects, textArt, textSize, type TextStyle } from "./textArt";

type Point = { x: number; y: number };
export interface Size { w: number; h: number }

interface Placed { x: number; y: number; angle: number; flipX: boolean; flipY: boolean }

export interface TextObject extends Placed {
  type: "text";
  text: string;
  // null: as wide as its longest line; otherwise lines wrap at it.
  width: number | null;
  color: string;
  style: TextStyle;
}

export interface ShapeStyle { width: number; fill: boolean; outline: boolean; opacity: number; corners: number; twoColors: boolean }

export interface ShapeObject extends Placed, Size {
  type: "shape";
  shape: ShapeKind;
  color: string;
  second: string;
  style: ShapeStyle;
  // Where symmetry and the tiled view painted it when it was drawn.
  copies?: Matrix[];
  tiled?: boolean;
}

export type PaintObject = TextObject | ShapeObject;

export function parseObject(json: string): PaintObject | null {
  if (!json) return null;
  try {
    const o = JSON.parse(json) as PaintObject;
    if (o.type === "text" && typeof o.text === "string") return { ...o, style: { ...noEffects, ...o.style } };
    return o.type === "shape" && o.w >= 0 && o.h >= 0 ? o : null;
  } catch {
    return null;
  }
}

export const sizeOf = (o: PaintObject): Size => (o.type === "text" ? textSize(o.text, o.style, o.width) : { w: o.w, h: o.h });

// From the box's own coordinates (its top left corner at 0, 0) to the picture's.
export function matrixOf(o: Placed, size: Size): Matrix {
  const [cos, sin] = [Math.cos(o.angle), Math.sin(o.angle)];
  const [fx, fy] = [o.flipX ? -1 : 1, o.flipY ? -1 : 1];
  const [a, b, c, d] = [cos * fx, sin * fx, -sin * fy, cos * fy];
  const [hw, hh] = [size.w / 2, size.h / 2];
  return [a, b, c, d, o.x + hw - a * hw - c * hh, o.y + hh - b * hw - d * hh];
}

export const through = (m: Matrix, p: Point): Point => ({ x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] });

export function toBox(o: Placed, size: Size, p: Point): Point {
  const [a, b, c, d, e, f] = matrixOf(o, size);
  const det = a * d - b * c;
  const [x, y] = [p.x - e, p.y - f];
  return { x: (d * x - c * y) / det, y: (a * y - b * x) / det };
}

export const boxCorners = (o: PaintObject, size = sizeOf(o)): Point[] =>
  [{ x: 0, y: 0 }, { x: size.w, y: 0 }, { x: size.w, y: size.h }, { x: 0, y: size.h }].map((p) => through(matrixOf(o, size), p));

// The same object with a new size, the point at `anchor` (shares of the box) staying where it is.
function anchored<O extends PaintObject>(before: O, after: O, anchor: Point): O {
  const [from, to] = [sizeOf(before), sizeOf(after)];
  const world = through(matrixOf(before, from), { x: anchor.x * from.w, y: anchor.y * from.h });
  const now = through(matrixOf(after, to), { x: anchor.x * to.w, y: anchor.y * to.h });
  return { ...after, x: after.x + world.x - now.x, y: after.y + world.y - now.y };
}

// Dragging a handle (-1, 0 or 1 across and down) to a point in the box. A text's sides set where it wraps, its corners
// its size; `keep` keeps a shape's proportions.
export function resizedBy(o: PaintObject, handle: Point, p: Point, keep: boolean): PaintObject {
  const size = sizeOf(o);
  const w = Math.max(1, handle.x > 0 ? p.x : handle.x < 0 ? size.w - p.x : size.w);
  const h = Math.max(1, handle.y > 0 ? p.y : handle.y < 0 ? size.h - p.y : size.h);
  const anchor = { x: handle.x < 0 ? 1 : 0, y: handle.y < 0 ? 1 : 0 };
  if (o.type === "text") {
    if (!handle.y) return anchored(o, { ...o, width: Math.max(o.style.size / 2, w) }, anchor);
    return anchored(o, scaledText(o, Math.max(w / size.w, h / size.h)), anchor);
  }
  const k = Math.max(w / Math.max(1, size.w), h / Math.max(1, size.h));
  return anchored(o, keep && handle.x && handle.y ? { ...o, w: size.w * k, h: size.h * k } : { ...o, w, h }, anchor);
}

const scaledText = (o: TextObject, k: number): TextObject => {
  const size = Math.min(4000, Math.max(2, o.style.size * k));
  return { ...o, width: o.width === null ? null : o.width * (size / o.style.size), style: { ...o.style, size } };
};

// Set from fields: the top left corner stays.
export function sized(o: PaintObject, size: Partial<Size>): PaintObject {
  if (o.type === "text") return anchored(o, { ...o, width: size.w ?? o.width }, { x: 0, y: 0 });
  return anchored(o, { ...o, ...size }, { x: 0, y: 0 });
}

// For a picture that changed its size: scaled, then moved.
export function refitted(o: PaintObject, scale: Point, by: Point): PaintObject {
  const size = sizeOf(o);
  const k = Math.sqrt(scale.x * scale.y);
  const next: PaintObject = o.type === "text" ? scaledText(o, k)
    : { ...o, w: o.w * scale.x, h: o.h * scale.y, style: { ...o.style, width: o.style.width * k, corners: o.style.corners * k } };
  const now = sizeOf(next);
  return { ...next, x: (o.x + size.w / 2) * scale.x + by.x - now.w / 2, y: (o.y + size.h / 2) * scale.y + by.y - now.h / 2 };
}

export const shapeFrom = (shape: ShapeKind, a: Point, b: Point): Pick<ShapeObject, "shape" | "x" | "y" | "w" | "h" | "flipX" | "flipY" | "angle"> => ({
  shape, x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y), angle: 0,
  // A line goes from the top left to the bottom right of its box, flipped when it rises.
  flipX: false, flipY: shape === "line" && (b.x - a.x) * (b.y - a.y) < 0,
});

// The object on a canvas of the picture's size, and the part it covers; null when nothing of it shows. `solid` leaves
// its opacity out.
export function drawObject(o: PaintObject, w: number, h: number, pixelArt: boolean, solid = false): { canvas: HTMLCanvasElement; bounds: Region } | null {
  const canvas = makeCanvas(w, h);
  const c = canvas.getContext("2d")!;
  const matrix = matrixOf(o, sizeOf(o));
  let bounds: Region;
  if (o.type === "text") {
    const art = textArt(o.text, o.style, o.color, { x: 0, y: 0, w, h }, { matrix, width: o.width });
    if (!art) return null;
    bounds = { x: art.x, y: art.y, w: art.canvas.width, h: art.canvas.height };
    c.drawImage(art.canvas, art.x, art.y);
  } else {
    const { fill, outline, width, corners, twoColors } = o.style;
    const line = o.shape === "line";
    const pad = width + 2;
    const points = boxCorners(o);
    const box = {
      x0: Math.min(...points.map((p) => p.x)) - pad, y0: Math.min(...points.map((p) => p.y)) - pad,
      x1: Math.max(...points.map((p) => p.x)) + pad, y1: Math.max(...points.map((p) => p.y)) + pad,
    };
    const places = placements(o.copies ?? [unchanged], box, o.tiled ? { w, h } : null);
    // Pixel lines are drawn cell by cell, which needs the real end points.
    const upright = o.angle === 0;
    const [a, b] = [{ x: 0, y: 0 }, { x: o.w, y: o.h }].map((p) => (upright ? through(matrix, p) : p)) as [Point, Point];
    for (const place of places) {
      c.save();
      c.transform(...place.matrix);
      if (!upright) c.transform(...matrix);
      drawShape(c, o.shape, a, b, {
        color: o.color, fill, outline: outline || line, width, pixel: pixelArt, corners, outlineColor: twoColors && fill && !line ? o.second : undefined,
      });
      c.restore();
    }
    const x = Math.min(...places.map((q) => q.box.x0));
    const y = Math.min(...places.map((q) => q.box.y0));
    bounds = { x, y, w: Math.max(...places.map((q) => q.box.x1)) - x, h: Math.max(...places.map((q) => q.box.y1)) - y };
  }
  if (pixelArt) hardenAlpha(c, bounds);
  if (solid || o.style.opacity >= 1) return { canvas, bounds };
  const faint = makeCanvas(w, h);
  const f = faint.getContext("2d")!;
  f.globalAlpha = o.style.opacity;
  f.drawImage(canvas, 0, 0);
  return { canvas: faint, bounds };
}

// What a layer with it is called.
export const nameOf = (o: PaintObject) => (o.type === "text" ? o.text.trim().split("\n")[0]!.slice(0, 40) || "Text" : { line: "Line", rect: "Rectangle", ellipse: "Ellipse" }[o.shape]);

