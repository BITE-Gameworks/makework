// Painting in several places at once: the copies symmetry makes of a stroke, and how a tiled picture wraps around.
// A copy is a canvas transform (a, b, c, d, e, f) in the picture's pixels.
export type Matrix = readonly [number, number, number, number, number, number];
type Point = { x: number; y: number };

export interface SymmetrySettings {
  on: boolean;
  // across: left and right mirror each other; updown: top and bottom; both: all four quarters.
  mode: "across" | "updown" | "both" | "radial";
  // Radial: copies around the center, each mirrored too with `mirror`.
  count: number;
  mirror: boolean;
  // The center, as shares of the picture's size.
  x: number;
  y: number;
}

export const unchanged: Matrix = [1, 0, 0, 1, 0, 0];
export const applied = (m: Matrix, p: Point): Point => ({ x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] });

// In pixel art the center is on a pixel's edge or middle, so copies land on whole pixels.
export function symmetryCenter(s: SymmetrySettings, w: number, h: number, pixelArt: boolean): Point {
  const snap = (v: number) => (pixelArt ? Math.round(v * 2) / 2 : v);
  return { x: snap(s.x * w), y: snap(s.y * h) };
}

// Turned by `angle` around c, after mirroring left and right when `mirrored`.
function turned(c: Point, angle: number, mirrored: boolean): Matrix {
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  const k = mirrored ? -1 : 1;
  return [cos * k, sin * k, -sin, cos, c.x - cos * k * c.x + sin * c.y, c.y - sin * k * c.x - cos * c.y];
}

// The copies of a stroke, itself first.
export function symmetryCopies(s: SymmetrySettings, w: number, h: number, pixelArt: boolean): Matrix[] {
  if (!s.on) return [unchanged];
  const c = symmetryCenter(s, w, h, pixelArt);
  const across: Matrix = [-1, 0, 0, 1, 2 * c.x, 0];
  const updown: Matrix = [1, 0, 0, -1, 0, 2 * c.y];
  if (s.mode === "across") return [unchanged, across];
  if (s.mode === "updown") return [unchanged, updown];
  if (s.mode === "both") return [unchanged, across, updown, [-1, 0, 0, -1, 2 * c.x, 2 * c.y]];
  const turns = Array.from({ length: Math.max(1, Math.round(s.count)) }, (_, i, all = Math.max(1, Math.round(s.count))) => (i * 2 * Math.PI) / all);
  return [unchanged, ...turns.slice(1).map((a) => turned(c, a, false)), ...(s.mirror ? turns.map((a) => turned(c, a, true)) : [])];
}

// How far to move something spanning x0 to x1 so each part of it that leaves a tile of `size` comes in on the other side.
export function wraps(x0: number, x1: number, size: number): number[] {
  const out: number[] = [];
  for (let i = Math.ceil(-x1 / size); i * size < size - x0; i++) out.push(i * size + 0);
  return out;
}

export interface Box { x0: number; y0: number; x1: number; y1: number }

export function boxThrough(m: Matrix, b: Box): Box {
  const points = [{ x: b.x0, y: b.y0 }, { x: b.x1, y: b.y0 }, { x: b.x1, y: b.y1 }, { x: b.x0, y: b.y1 }].map((p) => applied(m, p));
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}

// The copies of something in `box`, with the ones a tiled picture of w x h needs around its edges, and where each lands.
export function placements(copies: Matrix[], box: Box, wrap: { w: number; h: number } | null): { matrix: Matrix; box: Box }[] {
  return copies.flatMap((m) => {
    const b = boxThrough(m, box);
    if (!wrap) return [{ matrix: m, box: b }];
    return wraps(b.x0, b.x1, wrap.w).flatMap((dx) => wraps(b.y0, b.y1, wrap.h).map((dy) => ({
      matrix: [m[0], m[1], m[2], m[3], m[4] + dx, m[5] + dy] as Matrix,
      box: { x0: b.x0 + dx, y0: b.y0 + dy, x1: b.x1 + dx, y1: b.y1 + dy },
    })));
  });
}
