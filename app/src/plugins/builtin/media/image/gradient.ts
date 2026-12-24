// The gradient tool: from one color to another (or to nothing) along a line or out from a point.
import type { PixelRect } from "../../canvas/geometry";

type Point = { x: number; y: number };
type Rgb = [number, number, number];

export type GradientKind = "linear" | "radial" | "mirror" | "cone";

export interface Gradient {
  // mirror: both ways from the start. cone: around it.
  kind: GradientKind;
  from: string;
  // null: fades out.
  to: string | null;
  // Only the two colors, mixed in a pattern of whole pixels, for pixel art.
  dither: boolean;
}

export const rgbOf = (hex: string): Rgb => {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

// When each pixel of an 8 by 8 pattern turns to the second color, evenly spread (a Bayer matrix), 0 to 1.
export const pattern = (() => {
  let m = [[0]];
  while (m.length < 8) {
    const n = m.length;
    m = Array.from({ length: n * 2 }, (_, y) => Array.from({ length: n * 2 }, (_, x) =>
      m[y % n]![x % n]! * 4 + (y < n ? (x < n ? 0 : 2) : x < n ? 3 : 1)));
  }
  return m.map((row) => row.map((v) => (v + 0.5) / 64));
})();

// How far along the gradient a point is, 0 to 1.
export function along(kind: Gradient["kind"], a: Point, b: Point, p: Point): number {
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const length = dx * dx + dy * dy || 1;
  const straight = ((p.x - a.x) * dx + (p.y - a.y) * dy) / length;
  const turn = (Math.atan2(p.y - a.y, p.x - a.x) - Math.atan2(dy, dx)) / (2 * Math.PI);
  const t = kind === "linear" ? straight : kind === "mirror" ? Math.abs(straight) : kind === "cone" ? turn - Math.floor(turn)
    : Math.hypot(p.x - a.x, p.y - a.y) / Math.sqrt(length);
  return Math.min(1, Math.max(0, t));
}

export function ditheredPixels(g: Gradient, a: Point, b: Point, r: PixelRect): Uint8ClampedArray<ArrayBuffer> {
  const out = new Uint8ClampedArray(r.w * r.h * 4);
  const from = rgbOf(g.from);
  const to = g.to === null ? null : rgbOf(g.to);
  for (let y = 0; y < r.h; y++) for (let x = 0; x < r.w; x++) {
    const [px, py] = [r.x + x, r.y + y];
    const color = along(g.kind, a, b, { x: px + 0.5, y: py + 0.5 }) > pattern[py & 7]![px & 7]! ? to : from;
    if (color) out.set([...color, 255], (y * r.w + x) * 4);
  }
  return out;
}

// Draws it over `r`, respecting the context's clip unless dithered.
export function drawGradient(ctx: CanvasRenderingContext2D, g: Gradient, a: Point, b: Point, r: PixelRect) {
  if (g.dither) return ctx.putImageData(new ImageData(ditheredPixels(g, a, b, r), r.w, r.h), r.x, r.y);
  const fill = g.kind === "linear" ? ctx.createLinearGradient(a.x, a.y, b.x, b.y)
    : g.kind === "mirror" ? ctx.createLinearGradient(2 * a.x - b.x, 2 * a.y - b.y, b.x, b.y)
    : g.kind === "cone" ? ctx.createConicGradient(Math.atan2(b.y - a.y, b.x - a.x), a.x, a.y)
    : ctx.createRadialGradient(a.x, a.y, 0, a.x, a.y, Math.max(0.01, Math.hypot(b.x - a.x, b.y - a.y)));
  const end = g.to ?? `rgb(${rgbOf(g.from).join(" ")} / 0)`;
  if (g.kind === "mirror") fill.addColorStop(0, end);
  fill.addColorStop(g.kind === "mirror" ? 0.5 : 0, g.from);
  fill.addColorStop(1, end);
  ctx.fillStyle = fill;
  ctx.fillRect(r.x, r.y, r.w, r.h);
}
