// Layers copied in another design app, pasted as layers here. It puts them on the clipboard as HTML holding a "fig-kiwi"
// buffer: a kiwi schema and a message of node changes, each compressed (deflate, or zstd in newer versions).
import { inflateSync, unzlibSync } from "fflate";
import { decompress as unzstd } from "fzstd";
import type { NewNode } from "./data";
import { decodeMessage, decodeSchema, type KiwiValue } from "./kiwi";
import {
  boxAt, defaultProps, effect, identity, stroke, type Constraints, type Rigid, type Effect, type EffectKind, type Gradient, type NodeKind, type Paint,
  type Props, type Stroke, type StrokeCap, type TextSizing, type TextStyle,
} from "./model";
import type { BooleanOp, StrokeStyle } from "./kiwiShapes";
import { mapPaths, mirrorVector, type Anchor, type SubPath, type Vector } from "./vector";

// Combines boolean parts and outlines their strokes (`kiwiShapes.ts`, loaded only when a copy has booleans).
interface Shapes {
  combine(op: BooleanOp, parts: SubPath[][]): SubPath[];
  stroke(paths: SubPath[], style: StrokeStyle): SubPath[];
}

const caps: Record<string, StrokeCap> = { ROUND: "round", SQUARE: "square" };
const dashOf = (n: Obj) => (Array.isArray(n.dashPattern) ? n.dashPattern.filter((d): d is number => typeof d === "number" && d > 0) : []);

type Obj = { [field: string]: KiwiValue };
type Point = { x: number; y: number };

const obj = (v: KiwiValue | undefined): Obj | undefined =>
  v && typeof v === "object" && !Array.isArray(v) && !(v instanceof Uint8Array) ? v as Obj : undefined;
const list = (v: KiwiValue | undefined): Obj[] => (Array.isArray(v) ? v.map(obj).filter((x): x is Obj => !!x) : []);
const num = (v: KiwiValue | undefined, fallback = 0) => (typeof v === "number" && Number.isFinite(v) ? v : fallback);
const str = (v: KiwiValue | undefined) => (typeof v === "string" ? v : "");
const bool = (v: KiwiValue | undefined) => v === true;

export const isKiwiCopy = (html: string) => html.includes("(figma)");

// The fig-kiwi buffer in the clipboard's HTML, base64 between its two markers.
export function kiwiBuffer(html: string): Uint8Array | null {
  const match = /\(figma\)([\s\S]*?)\(\/figma\)/.exec(html);
  if (!match) return null;
  try {
    const binary = atob(match[1].replace(/\s+/g, ""));
    return Uint8Array.from(binary, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

const zstdMagic = [0x28, 0xb5, 0x2f, 0xfd];

function inflate(data: Uint8Array): Uint8Array {
  if (zstdMagic.every((b, i) => data[i] === b)) return unzstd(data);
  try {
    return inflateSync(data);
  } catch {
    return unzlibSync(data);
  }
}

// The header ("fig-kiwi", or "fig-jam." from FigJam), a version, then chunks each led by their length.
export function decodeKiwiCopy(buffer: Uint8Array): Obj {
  const header = String.fromCharCode(...buffer.subarray(0, 8));
  if (header !== "fig-kiwi" && header !== "fig-jam.") throw new Error("That isn't a copy of design layers.");
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const chunks: Uint8Array[] = [];
  for (let at = 12; at + 4 <= buffer.length;) {
    const length = view.getUint32(at, true);
    chunks.push(buffer.subarray(at + 4, at + 4 + length));
    at += 4 + length;
  }
  if (chunks.length < 2) throw new Error("The copied layers are incomplete.");
  return decodeMessage(decodeSchema(inflate(chunks[0])), inflate(chunks[1]));
}

const guidKey = (g: Obj | undefined) => (g ? `${num(g.sessionID)}:${num(g.localID)}` : "");

function hex(c: Obj | undefined): string {
  const part = (v: KiwiValue | undefined) => Math.round(Math.min(1, Math.max(0, num(v))) * 255).toString(16).padStart(2, "0");
  return c ? `#${part(c.r)}${part(c.g)}${part(c.b)}` : "#000000";
}
const alpha = (c: Obj | undefined) => num(c?.a, 1);

// A paint transform maps the layer's unit square into gradient space, where a linear gradient runs from (0, 0.5)
// to (1, 0.5). Its inverse gives where the gradient starts and ends on the layer.
function gradientAngle(t: Obj | undefined, width: number, height: number): number {
  if (!t) return 90;
  const [a, b, c, d, e, f] = [num(t.m00, 1), num(t.m01), num(t.m02), num(t.m10), num(t.m11, 1), num(t.m12)];
  const det = a * e - b * d;
  if (Math.abs(det) < 1e-9) return 90;
  const inverse = (x: number, y: number): Point => ({ x: (e * (x - c) - b * (y - f)) / det, y: (-d * (x - c) + a * (y - f)) / det });
  const start = inverse(0, 0.5);
  const end = inverse(1, 0.5);
  const dx = (end.x - start.x) * width;
  const dy = (end.y - start.y) * height;
  return Math.round((Math.atan2(dx, -dy) * 180) / Math.PI);
}

// Image files aren't in the copy: an image fill comes in as a flat placeholder of its size.
const imagePlaceholder = "#8a8f98";

function toPaint(p: Obj, width: number, height: number): Paint | null {
  const type = str(p.type);
  const opacity = num(p.opacity, 1);
  const visible = p.visible !== false;
  if (type === "IMAGE") return { color: imagePlaceholder, opacity, visible };
  if (type === "SOLID") return { color: hex(obj(p.color)), opacity: opacity * alpha(obj(p.color)), visible };
  if (type.startsWith("GRADIENT_")) {
    const stops = list(p.stops).map((s) => ({ color: hex(obj(s.color)), opacity: alpha(obj(s.color)), position: num(s.position) }));
    if (stops.length === 0) return null;
    const gradient: Gradient = {
      kind: type === "GRADIENT_LINEAR" ? "linear" : "radial", angle: gradientAngle(obj(p.transform), width, height), stops,
    };
    return { color: stops[0].color, opacity, visible, gradient };
  }
  return null;
}

const strokeAligns: Record<string, Stroke["align"]> = { INSIDE: "inside", OUTSIDE: "outside", CENTER: "center" };
const effectKinds: Record<string, EffectKind> = {
  DROP_SHADOW: "drop-shadow", INNER_SHADOW: "inner-shadow", FOREGROUND_BLUR: "layer-blur", BACKGROUND_BLUR: "background-blur",
};
const hConstraints: Record<string, Constraints["h"]> = { MIN: "left", MAX: "right", CENTER: "center", STRETCH: "both", SCALE: "scale" };
const vConstraints: Record<string, Constraints["v"]> = { MIN: "top", MAX: "bottom", CENTER: "center", STRETCH: "both", SCALE: "scale" };
const sizings: Record<string, TextSizing> = { WIDTH_AND_HEIGHT: "width", HEIGHT: "height", NONE: "fixed", TRUNCATE: "fixed" };
const weights: [RegExp, number][] = [
  [/thin|hairline/i, 100], [/extra ?light|ultra ?light/i, 200], [/light/i, 300], [/medium/i, 500], [/semi ?bold|demi ?bold/i, 600],
  [/extra ?bold|ultra ?bold/i, 800], [/black|heavy/i, 900], [/bold/i, 700],
];

function textStyleOf(n: Obj): TextStyle {
  const font = obj(n.fontName);
  const style = str(font?.style);
  const size = num(n.fontSize, 16);
  const line = obj(n.lineHeight);
  const lineValue = num(line?.value);
  const units = str(line?.units);
  const lineHeight = units === "PIXELS" ? lineValue / size : units === "RAW" ? lineValue
    : units === "PERCENT" && lineValue !== 100 ? lineValue / 100 : 0;
  const spacing = obj(n.letterSpacing);
  const decoration = str(n.textDecoration);
  return {
    family: str(font?.family) || "Inter",
    size,
    weight: weights.find(([pattern]) => pattern.test(style))?.[1] ?? 400,
    italic: /italic|oblique/i.test(style),
    align: ({ CENTER: "center", RIGHT: "right" } as const)[str(n.textAlignHorizontal) as "CENTER" | "RIGHT"] ?? "left",
    lineHeight,
    letterSpacing: str(spacing?.units) === "PERCENT" ? (num(spacing?.value) * size) / 100 : num(spacing?.value),
    verticalAlign: ({ CENTER: "middle", BOTTOM: "bottom" } as const)[str(n.textAlignVertical) as "CENTER" | "BOTTOM"] ?? "top",
    underline: decoration === "UNDERLINE",
    strike: decoration === "STRIKETHROUGH",
  };
}

// A cubic from a quadratic's control point.
const quadControls = (from: Point, control: Point, to: Point): [Point, Point] => [
  { x: from.x + (2 / 3) * (control.x - from.x), y: from.y + (2 / 3) * (control.y - from.y) },
  { x: to.x + (2 / 3) * (control.x - to.x), y: to.y + (2 / 3) * (control.y - to.y) },
];

const near = (a: Point, b: Point) => Math.abs(a.x - b.x) < 1e-3 && Math.abs(a.y - b.y) < 1e-3;

// Geometry blobs: a command byte (0 close, 1 move, 2 line, 3 quadratic, 4 cubic) and its float32 points.
export function commandPaths(blob: Uint8Array): SubPath[] {
  const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
  const paths: SubPath[] = [];
  let current: SubPath | null = null;
  let at = 0;
  const point = (): Point => {
    const p = { x: view.getFloat32(at, true), y: view.getFloat32(at + 4, true) };
    at += 8;
    return p;
  };
  const sizes = [0, 1, 1, 2, 3];
  while (at < blob.length) {
    const command = blob[at++];
    if (command > 4 || at + sizes[command] * 8 > blob.length) break;
    if (command === 0) {
      if (current && current.points.length > 1) {
        const first = current.points[0];
        const last = current.points.at(-1)!;
        if (near(first, last)) {
          first.in = last.in;
          current.points.pop();
        }
        current.closed = true;
      }
      current = null;
      continue;
    }
    if (command === 1) {
      current = { points: [point()], closed: false };
      paths.push(current);
      continue;
    }
    if (!current) {
      current = { points: [{ x: 0, y: 0 }], closed: false };
      paths.push(current);
    }
    const prev = current.points.at(-1)!;
    if (command === 2) current.points.push(point());
    else if (command === 3) {
      const control = point();
      const to = point();
      const [c1, c2] = quadControls(prev, control, to);
      prev.out = c1;
      current.points.push({ ...to, in: c2 });
    } else {
      const c1 = point();
      const c2 = point();
      const to = point();
      prev.out = c1;
      current.points.push({ ...to, in: c2 });
    }
  }
  return paths.filter((p) => p.points.length > 1);
}

interface Segment {
  start: number;
  end: number;
  startTangent: Point;
  endTangent: Point;
}

// A vector network: vertices, the segments between them (with curve tangents relative to their ends) and the
// regions they enclose (loops of segments; a region's style id carries its winding rule in the lowest bit).
export function networkPaths(blob: Uint8Array, scale: Point): SubPath[] | null {
  const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
  if (blob.length < 12) return null;
  const [vertexCount, segmentCount, regionCount] = [0, 4, 8].map((o) => view.getUint32(o, true));
  if (12 + vertexCount * 12 + segmentCount * 28 > blob.length) return null;
  let at = 12;
  const f32 = () => {
    const v = view.getFloat32(at, true);
    at += 4;
    return v;
  };
  const u32 = () => {
    const v = view.getUint32(at, true);
    at += 4;
    return v;
  };
  const vertices: Point[] = [];
  for (let i = 0; i < vertexCount; i++) {
    u32();
    vertices.push({ x: f32() * scale.x, y: f32() * scale.y });
  }
  const segments: Segment[] = [];
  for (let i = 0; i < segmentCount; i++) {
    u32();
    const start = u32();
    const startTangent = { x: f32() * scale.x, y: f32() * scale.y };
    const end = u32();
    const endTangent = { x: f32() * scale.x, y: f32() * scale.y };
    if (start >= vertexCount || end >= vertexCount) return null;
    segments.push({ start, end, startTangent, endTangent });
  }
  const loops: number[][] = [];
  for (let r = 0; r < regionCount && at + 8 <= blob.length; r++) {
    u32();
    const loopCount = u32();
    for (let l = 0; l < loopCount && at + 4 <= blob.length; l++) {
      const count = u32();
      if (at + count * 4 > blob.length) return null;
      const loop: number[] = [];
      for (let i = 0; i < count; i++) loop.push(u32());
      if (loop.every((s) => s < segmentCount)) loops.push(loop);
    }
  }

  const handle = (vertex: number, tangent: Point): Point | null =>
    (tangent.x === 0 && tangent.y === 0 ? null : { x: vertices[vertex].x + tangent.x, y: vertices[vertex].y + tangent.y });
  // Walks segments in order from `from`, each turned around when it is stored the other way.
  const walk = (ids: number[], from: number, closed: boolean): SubPath => {
    const points: Anchor[] = [{ ...vertices[from] }];
    let at = from;
    for (const id of ids) {
      const s = segments[id];
      const forward = s.start === at;
      const [a, b, ta, tb] = forward ? [s.start, s.end, s.startTangent, s.endTangent] : [s.end, s.start, s.endTangent, s.startTangent];
      points.at(-1)!.out = handle(a, ta);
      const next: Anchor = { ...vertices[b], in: handle(b, tb) };
      if (closed && b === from && points.length > 1) points[0].in = next.in;
      else points.push(next);
      at = b;
    }
    return { points, closed };
  };

  const used = new Set<number>();
  const paths: SubPath[] = [];
  for (const loop of loops) {
    if (loop.length === 0) continue;
    loop.forEach((s) => used.add(s));
    const first = segments[loop[0]];
    const second = segments[loop[1] ?? loop[0]];
    const from = loop.length > 1 && (first.start === second.start || first.start === second.end) ? first.end : first.start;
    paths.push(walk(loop, from, true));
  }
  // Segments outside regions are open strokes, chained where one ends at the next.
  for (let i = 0; i < segments.length; i++) {
    if (used.has(i)) continue;
    const chain = [i];
    used.add(i);
    const from = segments[i].start;
    let end = segments[i].end;
    for (let next = segments.findIndex((s, j) => !used.has(j) && (s.start === end || s.end === end)); next >= 0;
      next = segments.findIndex((s, j) => !used.has(j) && (s.start === end || s.end === end))) {
      used.add(next);
      chain.push(next);
      end = segments[next].start === end ? segments[next].end : segments[next].start;
      if (end === from) break;
    }
    paths.push(walk(chain, from, end === from && chain.length > 1));
  }
  return paths.filter((p) => p.points.length > 1);
}

const kindOf = (n: Obj): NodeKind | null => {
  switch (str(n.type)) {
    case "FRAME": return bool(n.resizeToFit) ? "group" : "frame";
    case "GROUP": return "group";
    case "SECTION": case "SYMBOL": case "INSTANCE": return "frame";
    case "RECTANGLE": case "ROUNDED_RECTANGLE": return "rect";
    case "ELLIPSE": return "ellipse";
    case "LINE": return "line";
    case "TEXT": return "text";
    case "VECTOR": case "STAR": case "REGULAR_POLYGON": case "BOOLEAN_OPERATION": return "path";
    default: return null;
  }
};

// An affine transform as the copy stores it: x' = m00 x + m01 y + m02, y' = m10 x + m11 y + m12.
type Matrix = [number, number, number, number, number, number];
const unit: Matrix = [1, 0, 0, 0, 1, 0];

function matrixOf(t: Obj | undefined): Matrix {
  return [num(t?.m00, 1), num(t?.m01), num(t?.m02), num(t?.m10), num(t?.m11, 1), num(t?.m12)];
}

function multiply([a, b, c, d, e, f]: Matrix, [g, h, i, j, k, l]: Matrix): Matrix {
  return [a * g + b * j, a * h + b * k, a * i + b * l + c, d * g + e * j, d * h + e * k, d * i + e * l + f];
}

// The rigid placement of a layer of height `height` on the page, and whether its content is mirrored there. A
// mirrored layer's box starts `height` further along its y axis, where its mirrored content begins.
function placement([a, , c, d, , f]: Matrix, flipped: boolean, height: number): Rigid {
  const angle = (Math.atan2(d, a) * 180) / Math.PI;
  if (!flipped) return { origin: { x: c, y: f }, angle };
  const rad = (angle * Math.PI) / 180;
  return { origin: { x: c + height * Math.sin(rad), y: f - height * Math.cos(rad) }, angle };
}

const applyMatrix = ([a, b, c, d, e, f]: Matrix, p: Point): Point => ({ x: a * p.x + b * p.y + c, y: d * p.x + e * p.y + f });

// Control points that bend a quarter circle.
const kappa = 0.5522847498;

function ellipsePath(w: number, h: number): SubPath {
  const [rx, ry, cx, cy] = [w / 2, h / 2, w / 2, h / 2];
  const point = (x: number, y: number, ix: number, iy: number, ox: number, oy: number): Anchor =>
    ({ x, y, in: { x: x + ix, y: y + iy }, out: { x: x + ox, y: y + oy } });
  return {
    closed: true,
    points: [
      point(cx, 0, -rx * kappa, 0, rx * kappa, 0),
      point(w, cy, 0, -ry * kappa, 0, ry * kappa),
      point(cx, h, rx * kappa, 0, -rx * kappa, 0),
      point(0, cy, 0, ry * kappa, 0, -ry * kappa),
    ],
  };
}

function rectPath(w: number, h: number, radius: number): SubPath {
  const r = Math.max(0, Math.min(radius, w / 2, h / 2));
  if (r === 0) return { closed: true, points: [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }] };
  const k = r * (1 - kappa);
  return {
    closed: true,
    points: [
      { x: r, y: 0, in: { x: k, y: 0 } }, { x: w - r, y: 0, out: { x: w - k, y: 0 } },
      { x: w, y: r, in: { x: w, y: k } }, { x: w, y: h - r, out: { x: w, y: h - k } },
      { x: w - r, y: h, in: { x: w - k, y: h } }, { x: r, y: h, out: { x: k, y: h } },
      { x: 0, y: h - r, in: { x: 0, y: h - k } }, { x: 0, y: r, out: { x: 0, y: k } },
    ],
  };
}

// A vector's sharp corners are rounded by its corner radius when it is drawn. Each corner between two straight
// segments becomes a curve, cut back by the radius along both sides (at most half of each side).
function roundCorners(paths: SubPath[], radius: number): SubPath[] {
  return paths.map((path) => {
    const pts = path.points;
    if (!path.closed || pts.length < 3) return path;
    const out: Anchor[] = [];
    pts.forEach((a, i) => {
      const prev = pts[(i - 1 + pts.length) % pts.length];
      const next = pts[(i + 1) % pts.length];
      const straight = !a.in && !a.out && !prev.out && !next.in;
      const [inLength, outLength] = [Math.hypot(a.x - prev.x, a.y - prev.y), Math.hypot(next.x - a.x, next.y - a.y)];
      const cut = Math.min(radius, inLength / 2, outLength / 2);
      if (!straight || cut <= 0.01) return void out.push(a);
      const toward = (p: Point, d: number, length: number): Point => ({ x: a.x + ((p.x - a.x) * d) / length, y: a.y + ((p.y - a.y) * d) / length });
      const start = toward(prev, cut, inLength);
      const end = toward(next, cut, outLength);
      out.push({ ...start, out: toward(prev, cut * (1 - kappa), inLength) }, { ...end, in: toward(next, cut * (1 - kappa), outLength) });
    });
    return { closed: true, points: out };
  });
}

// Polygons and stars fill their box: points around a circle from the top, stretched to the box.
function polygonPath(w: number, h: number, count: number, innerScale: number | null): SubPath {
  const n = Math.max(3, Math.round(count));
  const raw: Point[] = [];
  for (let i = 0; i < n * (innerScale === null ? 1 : 2); i++) {
    const r = innerScale !== null && i % 2 === 1 ? innerScale : 1;
    const a = -Math.PI / 2 + (i * Math.PI * 2) / (innerScale === null ? n : n * 2);
    raw.push({ x: Math.cos(a) * r, y: Math.sin(a) * r });
  }
  const [minX, maxX] = [Math.min(...raw.map((p) => p.x)), Math.max(...raw.map((p) => p.x))];
  const [minY, maxY] = [Math.min(...raw.map((p) => p.y)), Math.max(...raw.map((p) => p.y))];
  return { closed: true, points: raw.map((p) => ({ x: ((p.x - minX) / (maxX - minX || 1)) * w, y: ((p.y - minY) / (maxY - minY || 1)) * h })) };
}

const byPosition = (a: Obj, b: Obj) => {
  const [x, y] = [str(obj(a.parentIndex)?.position), str(obj(b.parentIndex)?.position)];
  return x < y ? -1 : x > y ? 1 : 0;
};

// The copied layers, top layers at their place on the source page, the rest inside their parents.
export function kiwiLayers(message: Obj, shapes?: Shapes): NewNode[] {
  const changes = list(message.nodeChanges).filter((n) => str(n.phase) !== "REMOVED");
  const blobs = list(message.blobs).map((b) => (b.bytes instanceof Uint8Array ? b.bytes : new Uint8Array()));
  const byId = new Map(changes.map((n) => [guidKey(obj(n.guid)), n]));
  const children = new Map<string, Obj[]>();
  for (const n of changes) {
    const parent = guidKey(obj(obj(n.parentIndex)?.guid));
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent)!.push(n);
  }
  for (const group of children.values()) group.sort(byPosition);
  const blob = (index: KiwiValue | undefined) => (typeof index === "number" ? blobs[index] : undefined);

  const geometryPaths = (n: Obj): SubPath[] => {
    const geometry = list(n.fillGeometry).length > 0 ? list(n.fillGeometry) : list(n.strokeGeometry);
    return geometry.flatMap((g) => {
      const data = blob(g.commandsBlob);
      return data ? commandPaths(data) : [];
    });
  };

  const networkOf = (n: Obj, width: number, height: number): SubPath[] | null => {
    const data = obj(n.vectorData);
    const normal = obj(data?.normalizedSize);
    const network = blob(data?.vectorNetworkBlob);
    if (!network) return null;
    const scale = { x: normal && num(normal.x) ? width / num(normal.x) : 1, y: normal && num(normal.y) ? height / num(normal.y) : 1 };
    return networkPaths(network, scale);
  };

  // A layer's own outline, in its own coordinates, for a path layer or a boolean's part. Null for a kind that has none.
  const outlineOf = (n: Obj): SubPath[] | null => {
    const size = obj(n.size);
    const [w, h] = [num(size?.x), num(size?.y)];
    switch (str(n.type)) {
      case "VECTOR": {
        const paths = networkOf(n, w, h);
        return paths && num(n.cornerRadius) > 0 ? roundCorners(paths, num(n.cornerRadius)) : paths;
      }
      case "RECTANGLE": case "ROUNDED_RECTANGLE": return [rectPath(w, h, num(n.cornerRadius))];
      case "ELLIPSE": return [ellipsePath(w, h)];
      case "REGULAR_POLYGON": return [polygonPath(w, h, num(n.count, 3), null)];
      case "STAR": return [polygonPath(w, h, num(n.count, 5), num(n.starInnerScale, 0.382))];
      case "BOOLEAN_OPERATION": return combinedOf(n);
      case "GROUP": return unionOfChildren(n);
      case "FRAME": return bool(n.resizeToFit) ? unionOfChildren(n) : [rectPath(w, h, num(n.cornerRadius))];
      default: return null;
    }
  };
  // A part's area in its parent's coordinates: its fill's, or its stroke's when it has a stroke and no fill.
  const partOf = (n: Obj): SubPath[] => {
    if (n.visible === false) return [];
    const m = matrixOf(obj(n.transform));
    const outline = outlineOf(n) ?? [];
    const shown = (key: string) => list(n[key]).some((p) => p.visible !== false);
    const area = shapes && !shown("fillPaints") && shown("strokePaints")
      ? shapes.stroke(outline, {
        width: num(n.strokeWeight, 1), align: strokeAligns[str(n.strokeAlign)] ?? "center", dash: dashOf(n), cap: caps[str(n.strokeCap)] ?? "butt",
      })
      : outline.map((p) => ({ ...p, closed: true }));
    return mapPaths(area, (p) => applyMatrix(m, p));
  };
  const childrenOf = (n: Obj) => children.get(guidKey(obj(n.guid))) ?? [];
  const unionOfChildren = (n: Obj): SubPath[] => (shapes ? shapes.combine("UNION", childrenOf(n).map(partOf)) : []);
  const combinedOf = (n: Obj): SubPath[] => {
    const op = str(n.booleanOperation) as BooleanOp;
    if (!shapes || !["UNION", "SUBTRACT", "INTERSECT", "XOR"].includes(op)) return [];
    try {
      return shapes.combine(op, childrenOf(n).map(partOf));
    } catch (e) {
      console.warn(`The boolean "${str(n.name)}" couldn't be combined:`, e);
      return [];
    }
  };

  const out: NewNode[] = [];
  let refs = 0;
  // `seen`: the layers on the way here, so a component that shows an instance of itself stops. Placements are
  // worked out on the page (`parentWorld`) and stored relative to the parent's box (`parentBox`): a mirrored group
  // can't be stored as one, so the mirror reaches the vectors inside it.
  const add = (n: Obj, parentRef: string | undefined, z: number, seen: Set<string>, parentWorld: Matrix, parentBox: Rigid) => {
    const kind = kindOf(n);
    if (!kind) return;
    const size = obj(n.size);
    const width = Math.max(kind === "line" ? 0 : 0.01, num(size?.x));
    const height = kind === "line" ? 0 : Math.max(0.01, num(size?.y));
    const world = multiply(parentWorld, matrixOf(obj(n.transform)));
    const flipped = world[0] * world[4] - world[1] * world[3] < 0;
    const place = placement(world, flipped, height);
    const box = boxAt(place, parentBox, width, height);

    const props: Props = defaultProps(kind);
    const paints = (key: string) => list(n[key]).map((p) => toPaint(p, width, height)).filter((p): p is Paint => !!p);
    props.fills = kind === "group" ? [] : paints("fillPaints");
    const weight = num(n.strokeWeight, 1);
    const align = kind === "line" || kind === "path" ? "center" : strokeAligns[str(n.strokeAlign)] ?? "inside";
    const dash = dashOf(n);
    const cap = caps[str(n.strokeCap)];
    props.strokes = kind === "group" ? [] : paints("strokePaints").map((p): Stroke => ({
      ...stroke(p.color, align, weight), ...p, gradient: null, width: weight, align, ...(dash.length ? { dash } : {}), ...(cap ? { cap } : {}),
    }));
    props.effects = list(n.effects).flatMap((e): Effect[] => {
      const effectKind = effectKinds[str(e.type)];
      if (!effectKind) return [];
      const offset = obj(e.offset);
      return [{
        ...effect(effectKind), visible: e.visible !== false, color: hex(obj(e.color)), opacity: alpha(obj(e.color)),
        x: num(offset?.x), y: num(offset?.y), blur: num(e.radius), spread: num(e.spread),
      }];
    });
    props.opacity = num(n.opacity, 1);
    props.visible = n.visible !== false;
    props.locked = bool(n.locked);
    props.mask = bool(n.mask);
    props.constraints = {
      h: hConstraints[str(n.horizontalConstraint)] ?? "left", v: vConstraints[str(n.verticalConstraint)] ?? "top",
    };
    if (kind === "frame") props.clip = !bool(n.frameMaskDisabled);
    props.radius = num(n.cornerRadius);
    if (bool(n.rectangleCornerRadiiIndependent)) {
      props.radii = [
        num(n.rectangleTopLeftCornerRadius), num(n.rectangleTopRightCornerRadius),
        num(n.rectangleBottomRightCornerRadius), num(n.rectangleBottomLeftCornerRadius),
      ];
    }
    if (kind === "text") {
      props.text = str(obj(n.textData)?.characters);
      props.textStyle = textStyleOf(n);
      props.sizing = sizings[str(n.textAutoResize)] ?? "fixed";
    }
    if (kind === "path") {
      const outline = outlineOf(n);
      const paths = outline && outline.length > 0 ? outline : geometryPaths(n);
      if (paths.length === 0) return;
      const vector: Vector = { w: width, h: height, paths };
      props.vector = flipped ? mirrorVector(vector, "y") : vector;
    }

    const ref = `pasted-${++refs}`;
    out.push({ ref, parent_ref: parentRef, kind, name: str(n.name) || "Layer", z, ...box, props });
    // A boolean's own geometry is the result; its operands are not layers of their own.
    if (str(n.type) === "BOOLEAN_OPERATION") return;
    const key = guidKey(obj(n.guid));
    let inside = children.get(key) ?? [];
    // Instances come without their layers: those of the component they show, when it was copied along.
    const symbol = guidKey(obj(obj(n.symbolData)?.symbolID));
    if (str(n.type) === "INSTANCE" && inside.length === 0 && byId.has(symbol) && !seen.has(symbol)) inside = children.get(symbol) ?? [];
    const next = new Set(seen).add(key);
    inside.forEach((child, i) => add(child, ref, i + 1, next, world, place));
  };

  // Top layers: on a page of the copy (not the hidden one holding copied components), or with no copied parent.
  const tops = changes.filter((n) => {
    const parent = byId.get(guidKey(obj(obj(n.parentIndex)?.guid)));
    return !parent ? kindOf(n) !== null : str(parent.type) === "CANVAS" && !bool(parent.internalOnly);
  }).sort(byPosition);
  tops.forEach((n, i) => add(n, undefined, i + 1, new Set(), unit, identity));
  return out;
}

// The copied layers, or null when the HTML holds no copy of design layers.
export async function pastedLayers(html: string): Promise<NewNode[] | null> {
  if (!isKiwiCopy(html)) return null;
  const buffer = kiwiBuffer(html);
  if (!buffer) throw new Error("Those copied layers can't be read.");
  const message = decodeKiwiCopy(buffer);
  const hasBooleans = list(message.nodeChanges).some((n) => str(n.type) === "BOOLEAN_OPERATION");
  const module = hasBooleans ? await import("./kiwiShapes") : undefined;
  const layers = kiwiLayers(message, module && { combine: module.combineShapes, stroke: module.strokeShape });
  if (layers.length === 0) throw new Error("None of those copied layers can be pasted here.");
  return layers;
}
