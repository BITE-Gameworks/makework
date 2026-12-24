// Text drawn with effects: bent lines, outlines, glow, shadow, depth, bevel and color fills. Effect sizes are shares of
// the text's size, so a look stays the same at any size.
import { fontStack } from "../canvas/fonts";
import { rgbOf } from "../media/image/gradient";
import { makeCanvas, type Region } from "./raster";
import { distances } from "./selectMask";
import type { Matrix } from "./symmetry";

export type TextFill = "color" | "gradient" | "metal" | "rainbow" | "none";
export type TextBend = "none" | "arc" | "wave" | "bulge" | "grow";

export interface TextEffects {
  fill: TextFill;
  fillTo: string;
  outline: number;
  outlineColor: string;
  // Gaps between letters up to this wide are filled by the outline, so it goes around a word as one line.
  outlineJoin: number;
  bevel: number;
  // 3D: how far the letters go back, in which direction (degrees), and how much they shrink on the way.
  depth: number;
  depthAngle: number;
  depthTaper: number;
  depthColor: string;
  shadow: number;
  shadowX: number;
  shadowY: number;
  shadowBlur: number;
  shadowColor: string;
  glow: number;
  glowColor: string;
  bend: TextBend;
  bendAmount: number;
}

export interface TextStyle extends TextEffects {
  size: number;
  font: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  // The underline and strikethrough stop at spaces.
  lineWords: boolean;
  align: "left" | "center" | "right";
  // Times the size.
  lineHeight: number;
  // Between letters, as a share of the size.
  spacing: number;
  opacity: number;
}

export const noEffects: TextEffects = {
  fill: "color", fillTo: "#ffffff", outline: 0, outlineColor: "#000000", outlineJoin: 0, bevel: 0,
  depth: 0, depthAngle: 45, depthTaper: 0, depthColor: "#444444",
  shadow: 0, shadowX: 0.06, shadowY: 0.06, shadowBlur: 0.05, shadowColor: "#000000",
  glow: 0, glowColor: "#ffffff", bend: "none", bendAmount: 0.5,
};

// Ready-made looks. `color` also changes the color painted with.
export const textLooks: { name: string; color?: string; effects: Partial<TextEffects> }[] = [
  { name: "Plain", effects: {} },
  { name: "Outline", color: "#ffffff", effects: { outline: 0.06 } },
  { name: "Hollow", effects: { fill: "none", outline: 0.04, outlineColor: "#ffffff" } },
  { name: "Shadow", effects: { shadow: 0.6 } },
  { name: "Neon", color: "#ffffff", effects: { outline: 0.02, outlineColor: "#ff4fd8", glow: 0.18, glowColor: "#ff1fc7" } },
  { name: "Block", color: "#ffd23f", effects: { depth: 0.2, depthColor: "#c2410c", outline: 0.02, outlineColor: "#7c2d12" } },
  { name: "Title", color: "#ffd23f", effects: { fill: "metal", depth: 0.9, depthAngle: 90, depthTaper: 0.45, depthColor: "#8a5a00", bevel: 0.6 } },
  { name: "Gold", color: "#e0a526", effects: { fill: "metal", bevel: 0.8, shadow: 0.5, outline: 0.015, outlineColor: "#5c3a00" } },
  { name: "Chrome", color: "#8fa3b8", effects: { fill: "metal", bevel: 0.7, depth: 0.1, depthAngle: 90, depthColor: "#2b3440" } },
  { name: "Comic", color: "#ffe600", effects: { fill: "gradient", fillTo: "#ff7a00", outline: 0.07, depth: 0.12, depthAngle: 60, depthColor: "#111111", bend: "arc", bendAmount: 0.2 } },
  { name: "Rainbow", effects: { fill: "rainbow", outline: 0.03, outlineColor: "#ffffff", shadow: 0.4 } },
  { name: "Pressed", color: "#9aa0a6", effects: { bevel: -0.7 } },
];

type Rgb = [number, number, number];
const css = (c: Rgb) => `rgb(${c.map(Math.round).join(" ")})`;
const mixed = (a: Rgb, b: Rgb, t: number) => a.map((v, i) => v + (b[i]! - v) * t) as Rgb;
const white: Rgb = [255, 255, 255];
const black: Rgb = [0, 0, 0];

const fontOf = (s: TextStyle) => `${s.italic ? "italic " : ""}${s.bold ? "bold " : ""}${s.size}px ${fontStack(s.font)}`;

// A piece of text as drawn: a line, or one letter when the lines are bent. `matrix` puts its baseline's middle in place.
// `word`: which word it is part of, counted through the text (-1: not one).
interface Piece { text: string; width: number; matrix: Matrix; word: number }

// Where the middle of a letter at `u` (from the text's middle) on a baseline `v` below the text's middle goes.
export function bent(kind: TextBend, amount: number, width: number, size: number, u: number, v: number): Piece["matrix"] {
  if (kind === "arc" && Math.abs(amount) > 0.001) {
    // All the way round at 1.
    const radius = width / (amount * 2 * Math.PI);
    const angle = u / radius;
    const r = radius - v;
    return [Math.cos(angle), Math.sin(angle), -Math.sin(angle), Math.cos(angle), r * Math.sin(angle), radius - r * Math.cos(angle)];
  }
  if (kind === "wave") {
    const turn = (u / width) * 2 * Math.PI;
    const high = amount * size;
    const slope = Math.atan((Math.cos(turn) * high * 2 * Math.PI) / width);
    return [Math.cos(slope), Math.sin(slope), -Math.sin(slope), Math.cos(slope), u, v + Math.sin(turn) * high];
  }
  if (kind === "bulge" || kind === "grow") {
    const tall = Math.max(0.1, kind === "bulge" ? 1 + amount * Math.cos((u / width) * Math.PI) : 1 + (amount * 2 * u) / width);
    return [1, 0, 0, tall, u, v * tall];
  }
  return [1, 0, 0, 1, u, v];
}

function tinted(shape: HTMLCanvasElement, fill: string | CanvasGradient): HTMLCanvasElement {
  const out = makeCanvas(shape.width, shape.height);
  const c = out.getContext("2d")!;
  c.drawImage(shape, 0, 0);
  c.globalCompositeOperation = "source-in";
  c.fillStyle = fill;
  c.fillRect(0, 0, out.width, out.height);
  return out;
}

const setUp = (c: CanvasRenderingContext2D, s: TextStyle) => {
  c.font = fontOf(s);
  if ("letterSpacing" in c) c.letterSpacing = `${s.spacing * s.size}px`;
  c.textAlign = "left";
  c.textBaseline = "alphabetic";
};

// The text's lines, wrapped at `width` between words when there is one, a longer word broken where it must be.
export function wrapped(text: string, width: number | null, widthOf: (part: string) => number): string[] {
  if (width === null) return text.split("\n");
  const lines: string[] = [];
  for (const paragraph of text.split("\n")) {
    let line = "";
    for (const word of paragraph.split(/(?<=\s)/)) {
      if (line && widthOf((line + word).trimEnd()) > width) {
        lines.push(line.trimEnd());
        line = "";
      }
      line += word;
      while ([...line.trimEnd()].length > 1 && widthOf(line.trimEnd()) > width) {
        const letters = [...line];
        let cut = letters.length - 1;
        while (cut > 1 && widthOf(letters.slice(0, cut).join("")) > width) cut--;
        lines.push(letters.slice(0, cut).join(""));
        line = letters.slice(cut).join("");
      }
    }
    lines.push(line.trimEnd());
  }
  return lines;
}

let measure: CanvasRenderingContext2D | undefined;
function layout(text: string, s: TextStyle, boxWidth: number | null) {
  measure ??= makeCanvas(1, 1).getContext("2d")!;
  const m = measure;
  setUp(m, s);
  const lines = wrapped(text, boxWidth, (part) => m.measureText(part).width);
  const widths = lines.map((line) => m.measureText(line).width);
  const lineHeight = s.size * s.lineHeight;
  return { measure: m, lines, widths, lineHeight, width: boxWidth ?? Math.max(s.size / 4, ...widths), height: lines.length * lineHeight };
}

export function textSize(text: string, s: TextStyle, width: number | null): { w: number; h: number } {
  const l = layout(text, s, width);
  return { w: l.width, h: l.height };
}

// Draws a shape on `onto` with its gaps narrower than twice `reach` filled: grown by that much, then shrunk again.
function joinUp(shape: HTMLCanvasElement, reach: number, onto: HTMLCanvasElement) {
  const source = shape.getContext("2d")!.getImageData(0, 0, shape.width, shape.height).data;
  let [x0, y0, x1, y1] = [shape.width, shape.height, -1, -1];
  for (let i = 3; i < source.length; i += 4) {
    if (!source[i]) continue;
    const at = (i - 3) / 4;
    const [x, y] = [at % shape.width, Math.floor(at / shape.width)];
    [x0, y0, x1, y1] = [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)];
  }
  if (x1 < 0) return;
  // Room around it, so growing doesn't reach the edge.
  const pad = reach + 2;
  const [w, h] = [x1 - x0 + 1 + pad * 2, y1 - y0 + 1 + pad * 2];
  const solid = new Uint8Array(w * h);
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++)
    if (source[(y * shape.width + x) * 4 + 3]! > 127) solid[(y - y0 + pad) * w + x - x0 + pad] = 1;
  const near = distances(solid, w, h, 1);
  const inside = distances(Uint8Array.from(near, (d) => Number(d <= reach * reach)), w, h, 0);
  const filled = makeCanvas(w, h);
  const c = filled.getContext("2d")!;
  const image = c.createImageData(w, h);
  for (let i = 0; i < inside.length; i++) image.data[i * 4 + 3] = Math.min(1, Math.max(0, Math.sqrt(inside[i]!) - reach)) * 255;
  c.putImageData(image, 0, 0);
  onto.getContext("2d")!.drawImage(filled, x0 - pad, y0 - pad);
}

// The text as a picture, its corner at (x, y). `box`: how its box is put in the picture, and the width its lines wrap
// and align in (null: the longest line's). `area` is what can be seen. Null when nothing would show.
export function textArt(text: string, s: TextStyle, color: string, area: Region, box: { matrix: Matrix; width: number | null }): { canvas: HTMLCanvasElement; x: number; y: number } | null {
  if (!text.trim()) return null;
  const { measure, lines, widths, width, height, lineHeight } = layout(text, s, box.width);
  const metrics = measure.measureText("Mg");
  const [up, down] = [metrics.fontBoundingBoxAscent ?? s.size, metrics.fontBoundingBoxDescent ?? s.size * 0.3];
  const middle = { x: width / 2, y: height / 2 };

  const pieces: Piece[] = [];
  // Bends go by the text, wherever in the box it is.
  const spanned = Math.max(1, ...widths);
  const aside = ((width - spanned) / 2) * (s.align === "left" ? -1 : s.align === "right" ? 1 : 0);
  const bendAt = (u: number, v: number): Matrix => {
    const [a, b, c, d, e, f] = bent(s.bend, s.bendAmount, spanned, s.size, u - aside, v);
    return [a, b, c, d, e + aside, f];
  };
  // The lines under and through the text: from and to along it, and how far down from the middle.
  const bars: { from: number; to: number; y: number; word: number }[] = [];
  const joins = s.outline > 0 && s.outlineJoin > 0;
  let words = 0;
  const thick = Math.max(1, s.size * 0.06);
  lines.forEach((line, i) => {
    const start = s.align === "left" ? -width / 2 : s.align === "right" ? width / 2 - widths[i]! : -widths[i]! / 2;
    const v = i * lineHeight + (lineHeight - up - down) / 2 + up - middle.y;
    const until = (end: number) => measure.measureText(line.slice(0, end)).width;
    const add = (part: string, from: number, wide: number, word: number) => pieces.push({
      text: part, width: wide, matrix: bendAt(start + from + wide / 2, v), word,
    });
    const inLine = [...line.matchAll(/\S+/g)].map((w) => ({ from: w.index, to: w.index + w[0].length, word: words++ }));
    const bar = (from: number, to: number, word: number) => {
      for (const y of [...(s.underline ? [s.size * 0.1] : []), ...(s.strike ? [-s.size * 0.3] : [])])
        bars.push({ from: start + until(from), to: start + until(to) - s.spacing * s.size, y: v + y, word });
    };
    if (s.lineWords || joins) for (const w of inLine) bar(w.from, w.to, w.word);
    if (!s.lineWords && inLine.length) bar(0, line.length, -1);
    if (s.bend === "none") {
      if (!joins) add(line, 0, widths[i]!, -1);
      else for (const w of inLine) add(line.slice(w.from, w.to), until(w.from), until(w.to) - until(w.from), w.word);
      return;
    }
    for (const { segment, index } of new Intl.Segmenter().segment(line)) {
      const from = until(index);
      add(segment, from, until(index + segment.length) - from, inLine.find((w) => index >= w.from && index < w.to)?.word ?? -1);
    }
  });

  const m = box.matrix;
  const toPicture = ([a, b, c, d, e, f]: Matrix): Matrix => {
    const [x, y] = [e + middle.x, f + middle.y];
    return [m[0] * a + m[2] * b, m[1] * a + m[3] * b, m[0] * c + m[2] * d, m[1] * c + m[3] * d, m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
  };
  // A bar as one outline following the bend.
  const barPath = (c: CanvasRenderingContext2D, bar: (typeof bars)[number]) => {
    const steps = s.bend === "none" ? 1 : Math.max(8, Math.ceil((bar.to - bar.from) / Math.max(1, s.size * 0.05)));
    const edge = (y: number) => Array.from({ length: steps + 1 }, (_, i) => toPicture(bendAt(bar.from + ((bar.to - bar.from) * i) / steps, y)));
    c.beginPath();
    for (const [, , , , x, y] of [...edge(bar.y), ...edge(bar.y + thick).reverse()]) c.lineTo(x - x0, y - y0);
    c.closePath();
  };
  const corners = pieces.flatMap((p) => {
    const at = toPicture(p.matrix);
    const spare = s.size * 0.3;
    return [[-p.width / 2 - spare, -up - spare], [p.width / 2 + spare, -up - spare], [-p.width / 2 - spare, down + spare], [p.width / 2 + spare, down + spare]]
      .map(([x, y]) => [at[0] * x! + at[2] * y! + at[4], at[1] * x! + at[3] * y! + at[5]]);
  });
  const spread = { x0: Math.min(...corners.map((p) => p[0]!)), y0: Math.min(...corners.map((p) => p[1]!)), x1: Math.max(...corners.map((p) => p[0]!)), y1: Math.max(...corners.map((p) => p[1]!)) };

  const outline = s.outline * s.size;
  const depth = s.depth * s.size;
  const join = outline > 0 ? Math.round((s.outlineJoin * s.size) / 2) : 0;
  const glow = s.glow * s.size;
  const shadowBlur = s.shadowBlur * s.size;
  const around = Math.ceil(outline + join + depth + Math.max(glow * 3, s.shadow > 0 ? shadowBlur * 3 + Math.max(Math.abs(s.shadowX), Math.abs(s.shadowY)) * s.size : 0)) + 4;
  // Only what can be seen is drawn, with what effects need from around it.
  const x0 = Math.floor(Math.max(spread.x0, area.x - around)) - around;
  const y0 = Math.floor(Math.max(spread.y0, area.y - around)) - around;
  const x1 = Math.ceil(Math.min(spread.x1, area.x + area.w + around)) + around;
  const y1 = Math.ceil(Math.min(spread.y1, area.y + area.h + around)) + around;
  if (x1 - x0 <= around * 2 || y1 - y0 <= around * 2) return null;
  const blank = () => makeCanvas(x1 - x0, y1 - y0);

  const drawn = (stroke: number, word: number | null = null) => {
    const out = blank();
    const c = out.getContext("2d")!;
    for (const p of pieces) {
      if (word !== null && p.word !== word) continue;
      const at = toPicture(p.matrix);
      c.setTransform(at[0], at[1], at[2], at[3], at[4] - x0, at[5] - y0);
      setUp(c, s);
      c.lineJoin = "round";
      c.lineWidth = stroke * 2;
      if (stroke) c.strokeText(p.text, -p.width / 2, 0);
      c.fillText(p.text, -p.width / 2, 0);
    }
    c.resetTransform();
    for (const bar of bars) {
      if (word !== null && bar.word !== word) continue;
      barPath(c, bar);
      if (stroke) c.stroke();
      c.fill();
    }
    return out;
  };
  const shape = drawn(0);
  const stroked = outline > 0 ? drawn(outline) : shape;
  const whole = stroked;
  // Each word by itself, so the spaces between words stay open.
  if (join > 0) for (let word = 0; word < words; word++) joinUp(drawn(outline, word), join, whole);

  const body = blank();
  const b = body.getContext("2d")!;
  if (depth > 0) {
    const side = rgbOf(s.depthColor);
    const [near, far] = [tinted(whole, css(side)), tinted(whole, css(mixed(side, black, 0.6)))];
    const steps = Math.min(400, Math.ceil(depth));
    const angle = (s.depthAngle * Math.PI) / 180;
    const center = { x: (spread.x0 + spread.x1) / 2 - x0, y: (spread.y0 + spread.y1) / 2 - y0 };
    for (let i = steps; i > 0; i--) {
      const k = i / steps;
      const size = 1 - s.depthTaper * k;
      b.setTransform(size, 0, 0, size, center.x * (1 - size) + Math.cos(angle) * depth * k, center.y * (1 - size) + Math.sin(angle) * depth * k);
      b.globalAlpha = 1;
      b.drawImage(far, 0, 0);
      b.globalAlpha = 1 - k;
      b.drawImage(near, 0, 0);
    }
    b.resetTransform();
    b.globalAlpha = 1;
  }

  const front = blank();
  const f = front.getContext("2d")!;
  if (outline > 0) f.drawImage(tinted(whole, s.outlineColor), 0, 0);
  if (s.fill === "none") {
    f.globalCompositeOperation = "destination-out";
    f.drawImage(shape, 0, 0);
    f.globalCompositeOperation = "source-over";
  } else {
    const [from, to] = [rgbOf(color), rgbOf(s.fillTo)];
    let fill: string | CanvasGradient = color;
    if (s.fill !== "color") {
      const spare = s.size * 0.3;
      const across = s.fill === "rainbow";
      const g = across ? f.createLinearGradient(spread.x0 - x0 + spare, 0, spread.x1 - x0 - spare, 0) : f.createLinearGradient(0, spread.y0 - y0 + spare, 0, spread.y1 - y0 - spare);
      const stops: [number, string][] = s.fill === "gradient" ? [[0, css(from)], [1, css(to)]]
        : s.fill === "metal" ? [[0.1, css(mixed(from, white, 0.8))], [0.48, css(from)], [0.54, css(mixed(from, black, 0.45))], [0.75, css(from)], [0.95, css(mixed(from, white, 0.6))]]
          : Array.from({ length: 7 }, (_, i) => [i / 6, `hsl(${i * 50} 95% 55%)`]);
      for (const [at, value] of stops) g.addColorStop(at, value);
      fill = g;
    }
    f.drawImage(tinted(shape, fill), 0, 0);
    if (s.bevel) {
      // Light from the top left: an edge is where the shape isn't covered by itself moved away from the light.
      const reach = Math.max(1, s.size * 0.035);
      const edge = (by: number, tint: string, alpha: number) => {
        const out = blank();
        const e = out.getContext("2d")!;
        e.drawImage(shape, 0, 0);
        e.globalCompositeOperation = "destination-out";
        e.filter = `blur(${reach / 2}px)`;
        e.drawImage(shape, by, by);
        e.filter = "none";
        f.globalAlpha = alpha;
        f.drawImage(tinted(out, tint), 0, 0);
        f.globalAlpha = 1;
      };
      const sign = Math.sign(s.bevel);
      edge(reach * sign, "#ffffff", Math.min(1, Math.abs(s.bevel)) * 0.85);
      edge(-reach * sign, "#000000", Math.min(1, Math.abs(s.bevel)) * 0.6);
    }
  }
  b.drawImage(front, 0, 0);

  const out = blank();
  const c = out.getContext("2d")!;
  if (s.shadow > 0) {
    c.globalAlpha = s.shadow;
    c.filter = shadowBlur > 0 ? `blur(${shadowBlur}px)` : "none";
    c.drawImage(tinted(body, s.shadowColor), s.shadowX * s.size, s.shadowY * s.size);
    c.globalAlpha = 1;
  }
  if (glow > 0) {
    const light = tinted(body, s.glowColor);
    for (const share of [1, 0.4]) {
      c.filter = `blur(${glow * share}px)`;
      c.drawImage(light, 0, 0);
    }
  }
  c.filter = "none";
  c.drawImage(body, 0, 0);
  return { canvas: out, x: x0, y: y0 };
}
