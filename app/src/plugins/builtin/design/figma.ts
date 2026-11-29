// Layers copied in Figma, pasted as layers here. Figma puts them on the clipboard as HTML holding a "fig-kiwi"
// buffer: a kiwi schema and a message of node changes, each compressed (deflate, or zstd in newer versions).
import { inflateSync, unzlibSync } from "fflate";
import { decompress as unzstd } from "fzstd";
import type { NewNode } from "./data";
import { decodeMessage, decodeSchema, type KiwiValue } from "./kiwi";
import {
  boxAt, defaultProps, effect, identity, stroke, type Constraints, type Effect, type EffectKind, type Gradient, type NodeKind, type Paint,
  type Props, type Stroke, type TextSizing, type TextStyle,
} from "./model";
import { mirrorVector, type Anchor, type SubPath, type Vector } from "./vector";

type Obj = { [field: string]: KiwiValue };
type Point = { x: number; y: number };

const obj = (v: KiwiValue | undefined): Obj | undefined =>
  v && typeof v === "object" && !Array.isArray(v) && !(v instanceof Uint8Array) ? v as Obj : undefined;
const list = (v: KiwiValue | undefined): Obj[] => (Array.isArray(v) ? v.map(obj).filter((x): x is Obj => !!x) : []);
const num = (v: KiwiValue | undefined, fallback = 0) => (typeof v === "number" && Number.isFinite(v) ? v : fallback);
const str = (v: KiwiValue | undefined) => (typeof v === "string" ? v : "");
const bool = (v: KiwiValue | undefined) => v === true;

export const isFigmaCopy = (html: string) => html.includes("(figma)");

// The fig-kiwi buffer in the clipboard's HTML, base64 between "(figma)" and "(/figma)".
export function figmaBuffer(html: string): Uint8Array | null {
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
export function decodeFigma(buffer: Uint8Array): Obj {
  const header = String.fromCharCode(...buffer.subarray(0, 8));
  if (header !== "fig-kiwi" && header !== "fig-jam.") throw new Error("That isn't something copied in Figma.");
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const chunks: Uint8Array[] = [];
  for (let at = 12; at + 4 <= buffer.length;) {
    const length = view.getUint32(at, true);
    chunks.push(buffer.subarray(at + 4, at + 4 + length));
    at += 4 + length;
  }
  if (chunks.length < 2) throw new Error("The Figma copy is incomplete.");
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

function toPaint(p: Obj, width: number, height: number): Paint | null {
  const type = str(p.type);
  const opacity = num(p.opacity, 1);
  const visible = p.visible !== false;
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

// Figma's geometry blobs: a command byte (0 close, 1 move, 2 line, 3 quadratic, 4 cubic) and its float32 points.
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

const byPosition = (a: Obj, b: Obj) => {
  const [x, y] = [str(obj(a.parentIndex)?.position), str(obj(b.parentIndex)?.position)];
  return x < y ? -1 : x > y ? 1 : 0;
};

// The layers in a Figma copy, top layers at their place on Figma's page, the rest inside their parents.
export function figmaLayers(message: Obj): NewNode[] {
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

  const out: NewNode[] = [];
  let refs = 0;
  // `seen`: the layers on the way here, so a component that shows an instance of itself stops.
  const add = (n: Obj, parentRef: string | undefined, z: number, seen: Set<string>) => {
    const kind = kindOf(n);
    if (!kind || bool(n.mask)) return;
    const size = obj(n.size);
    const width = Math.max(kind === "line" ? 0 : 0.01, num(size?.x));
    const height = kind === "line" ? 0 : Math.max(0.01, num(size?.y));
    const t = obj(n.transform);
    const [m00, m01, m10, m11] = [num(t?.m00, 1), num(t?.m01), num(t?.m10), num(t?.m11, 1)];
    const flipped = m00 * m11 - m01 * m10 < 0;
    const angle = (Math.atan2(m10, m00) * 180) / Math.PI;
    const box = boxAt({ origin: { x: num(t?.m02), y: num(t?.m12) }, angle }, identity, width, height);

    const props: Props = defaultProps(kind);
    const paints = (key: string) => list(n[key]).map((p) => toPaint(p, width, height)).filter((p): p is Paint => !!p);
    props.fills = kind === "group" ? [] : paints("fillPaints");
    const weight = num(n.strokeWeight, 1);
    const align = kind === "line" || kind === "path" ? "center" : strokeAligns[str(n.strokeAlign)] ?? "inside";
    props.strokes = kind === "group" ? [] : paints("strokePaints").map((p): Stroke => ({ ...stroke(p.color, align, weight), ...p, gradient: null, width: weight, align }));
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
      const data = obj(n.vectorData);
      const normal = obj(data?.normalizedSize);
      const network = str(n.type) === "VECTOR" ? blob(data?.vectorNetworkBlob) : undefined;
      const scale = { x: normal && num(normal.x) ? width / num(normal.x) : 1, y: normal && num(normal.y) ? height / num(normal.y) : 1 };
      const paths = (network && networkPaths(network, scale)) || geometryPaths(n);
      if (paths.length === 0) return;
      const vector: Vector = { w: width, h: height, paths };
      props.vector = flipped ? mirrorVector(vector, "y") : vector;
    }

    const ref = `figma-${++refs}`;
    out.push({ ref, parent_ref: parentRef, kind, name: str(n.name) || "Layer", z, ...box, props });
    // A boolean's own geometry is the result; its operands are not layers of their own.
    if (str(n.type) === "BOOLEAN_OPERATION") return;
    const key = guidKey(obj(n.guid));
    let inside = children.get(key) ?? [];
    // Instances come without their layers: those of the component they show, when it was copied along.
    const symbol = guidKey(obj(obj(n.symbolData)?.symbolID));
    if (str(n.type) === "INSTANCE" && inside.length === 0 && byId.has(symbol) && !seen.has(symbol)) inside = children.get(symbol) ?? [];
    const next = new Set(seen).add(key);
    inside.forEach((child, i) => add(child, ref, i + 1, next));
  };

  // Top layers: on a page of the copy (not the hidden one holding copied components), or with no copied parent.
  const tops = changes.filter((n) => {
    const parent = byId.get(guidKey(obj(obj(n.parentIndex)?.guid)));
    return !parent ? kindOf(n) !== null : str(parent.type) === "CANVAS" && !bool(parent.internalOnly);
  }).sort(byPosition);
  tops.forEach((n, i) => add(n, undefined, i + 1, new Set()));
  return out;
}

// The copied layers, or null when the HTML holds no Figma copy.
export function figmaClipboard(html: string): NewNode[] | null {
  const buffer = figmaBuffer(html);
  if (!buffer) return null;
  const layers = figmaLayers(decodeFigma(buffer));
  if (layers.length === 0) throw new Error("Nothing in that Figma copy can be pasted here.");
  return layers;
}
