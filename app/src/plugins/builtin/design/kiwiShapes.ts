// Boolean shapes from pasted layers (union, subtract, intersect, exclude), combined from their parts with Paper.js. The
// copy holds only the parts, not the result. Loaded only for copies that have booleans.
import paper from "paper/dist/paper-core";
import type { Point, StrokeAlign, StrokeCap } from "./model";
import type { SubPath } from "./vector";

export type BooleanOp = "UNION" | "SUBTRACT" | "INTERSECT" | "XOR";

let scope: paper.PaperScope | null = null;

// Paper makes shapes inside a project; one without a view needs no canvas.
function ready(): paper.PaperScope {
  if (!scope) {
    scope = new paper.PaperScope();
    new scope.Project(new scope.Size(1, 1));
  }
  scope.activate();
  return scope;
}

function toPaper(s: paper.PaperScope, paths: SubPath[], keepOpen = false): paper.CompoundPath {
  const children = paths.filter((p) => p.points.length > 1).map((p) => new s.Path({
    segments: p.points.map((a) => new s.Segment(
      new s.Point(a.x, a.y),
      a.in ? new s.Point(a.in.x - a.x, a.in.y - a.y) : undefined,
      a.out ? new s.Point(a.out.x - a.x, a.out.y - a.y) : undefined,
    )),
    closed: keepOpen ? p.closed : true,
    insert: false,
  }));
  return new s.CompoundPath({ children, fillRule: "nonzero", insert: false });
}

function fromPaper(item: paper.PathItem): SubPath[] {
  const paths = item instanceof paper.CompoundPath ? (item.children as paper.Path[]) : [item as paper.Path];
  return paths.filter((p) => p.segments.length > 1).map((p) => ({
    closed: p.closed,
    points: p.segments.map((seg) => ({
      x: seg.point.x, y: seg.point.y,
      in: seg.handleIn.isZero() ? null : { x: seg.point.x + seg.handleIn.x, y: seg.point.y + seg.handleIn.y },
      out: seg.handleOut.isZero() ? null : { x: seg.point.x + seg.handleOut.x, y: seg.point.y + seg.handleOut.y },
    })),
  }));
}

// The parts combined in order, the first with the second, that with the third, and so on.
export function combineShapes(op: BooleanOp, parts: SubPath[][]): SubPath[] {
  const shapes = parts.filter((p) => p.length > 0);
  if (shapes.length === 0) return [];
  const s = ready();
  const method = ({ UNION: "unite", SUBTRACT: "subtract", INTERSECT: "intersect", XOR: "exclude" } as const)[op];
  let result: paper.PathItem = toPaper(s, shapes[0]);
  for (const next of shapes.slice(1)) result = result[method](toPaper(s, next), { insert: false });
  return fromPaper(result);
}

export interface StrokeStyle {
  width: number;
  align: StrokeAlign;
  dash: number[];
  cap: StrokeCap;
}

// How far a flattened curve may stray from the real one, in layer units.
const flatness = 0.25;
// Joins are only filled in where the line turns by more than this (radians); flattened curves turn less.
const joinAngle = 0.15;

// The area a stroke covers, as filled paths: what a boolean combines for a part that has only a stroke.
export function strokeShape(paths: SubPath[], style: StrokeStyle): SubPath[] {
  if (style.width <= 0) return [];
  const s = ready();
  const closed = paths.some((p) => p.closed);
  // An inside or outside stroke is a centered one twice as wide, cut to the shape or to outside it.
  const sided = closed && style.align !== "center";
  const width = sided ? style.width * 2 : style.width;
  const lines: { points: Point[]; closed: boolean }[] = [];
  for (const child of toPaper(s, paths, true).children as paper.Path[]) {
    const flat = child.clone({ insert: false });
    flat.flatten(flatness);
    const points = flat.segments.map((seg) => ({ x: seg.point.x, y: seg.point.y }));
    if (flat.closed && points.length > 1) points.push(points[0]);
    lines.push(...dashed(points, style.dash, flat.closed));
  }
  const parts: paper.PathItem[] = [];
  const r = width / 2;
  for (const line of lines) {
    const pts = line.points;
    const last = pts.length - 1;
    // The turn at each point; a closed line turns at its start (and end) too.
    const turns = pts.map((p, i) => {
      if (i > 0 && i < last) return turnAt(pts[i - 1], p, pts[i + 1]);
      return line.closed && last > 1 ? turnAt(pts[last - 1], pts[0], pts[1]) : 0;
    });
    const square = !line.closed && style.cap === "square";
    // Small turns (flattened curves) are closed by lengthening both sides to meet; larger ones get a round join.
    const reach = (i: number) => (turns[i] <= joinAngle ? r * Math.tan(turns[i] / 2) : 0);
    for (let i = 0; i < last; i++) {
      const quad = segmentQuad(s, pts[i], pts[i + 1], r, [square && i === 0 ? r : reach(i), square && i + 1 === last ? r : reach(i + 1)]);
      if (quad) parts.push(quad);
    }
    for (let i = line.closed ? 0 : 1; i < last; i++)
      if (turns[i] > joinAngle) parts.push(new s.Path.Circle({ center: [pts[i].x, pts[i].y], radius: r, insert: false }));
    if (!line.closed && style.cap === "round" && pts.length > 1)
      for (const end of [pts[0], pts[pts.length - 1]]) parts.push(new s.Path.Circle({ center: [end.x, end.y], radius: r, insert: false }));
  }
  if (parts.length === 0) return [];
  let area: paper.PathItem = new s.CompoundPath({ children: [], insert: false });
  for (const part of parts) area = area.unite(part, { insert: false });
  if (sided) {
    const shape = toPaper(s, paths.filter((p) => p.closed));
    area = style.align === "inside" ? area.intersect(shape, { insert: false }) : area.subtract(shape, { insert: false });
  }
  return fromPaper(area);
}

// A polyline cut into its dashes; the whole line without a dash pattern.
function dashed(points: Point[], dash: number[], closed: boolean): { points: Point[]; closed: boolean }[] {
  const pattern = dash.filter((d) => d > 0);
  if (pattern.length === 0 || pattern.reduce((a, b) => a + b, 0) <= 0) return [{ points, closed }];
  const out: { points: Point[]; closed: boolean }[] = [];
  let index = 0;
  let left = pattern[0];
  let on = true;
  let current: Point[] = [points[0]];
  for (let i = 0; i + 1 < points.length; i++) {
    const b = points[i + 1];
    let a = points[i];
    let length = Math.hypot(b.x - a.x, b.y - a.y);
    while (length > left) {
      const t = left / length;
      const cut = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
      if (on) out.push({ points: [...current, cut], closed: false });
      current = [cut];
      on = !on;
      index = (index + 1) % pattern.length;
      length -= left;
      left = pattern[index];
      a = cut;
    }
    left -= length;
    current.push(b);
  }
  if (on && current.length > 1) out.push({ points: current, closed: false });
  return out;
}

function turnAt(a: Point, b: Point, c: Point): number {
  const [x1, y1, x2, y2] = [b.x - a.x, b.y - a.y, c.x - b.x, c.y - b.y];
  return Math.abs(Math.atan2(x1 * y2 - y1 * x2, x1 * x2 + y1 * y2));
}

// A segment's stroke as a quad, `r` to either side, lengthened by `extend` at its start and end.
function segmentQuad(s: paper.PaperScope, a: Point, b: Point, r: number, extend: [number, number]): paper.Path | null {
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  if (length < 1e-6) return null;
  const [ux, uy] = [(b.x - a.x) / length, (b.y - a.y) / length];
  const [nx, ny] = [-uy * r, ux * r];
  const start = { x: a.x - ux * extend[0], y: a.y - uy * extend[0] };
  const end = { x: b.x + ux * extend[1], y: b.y + uy * extend[1] };
  return new s.Path({
    segments: [[start.x + nx, start.y + ny], [end.x + nx, end.y + ny], [end.x - nx, end.y - ny], [start.x - nx, start.y - ny]],
    closed: true,
    insert: false,
  });
}
