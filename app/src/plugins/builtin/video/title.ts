// Titles drawn as text on the timeline's picture.
import { fontStack } from "../canvas/fonts";
import { makeCanvas } from "../canvas/makeCanvas";
import type { Title } from "./model";

const measure = () => makeCanvas(1, 1).getContext("2d")!;
let measuring: CanvasRenderingContext2D | undefined;
const fontOf = (t: Title) => `${t.italic ? "italic " : ""}${t.weight} ${t.size}px ${fontStack(t.font)}`;

function linesOf(t: Title, width: number): string[] {
  const c = (measuring ??= measure());
  c.font = fontOf(t);
  return t.text.split("\n").flatMap((paragraph) => {
    const lines: string[] = [];
    let line = "";
    for (const word of paragraph.split(/(?<=\s)/)) {
      if (line && c.measureText((line + word).trimEnd()).width > width) {
        lines.push(line.trimEnd());
        line = "";
      }
      line += word;
    }
    return [...lines, line.trimEnd()];
  });
}

// The size its lines take, in the timeline's pixels.
export function titleSize(t: Title, frame: { width: number }) {
  const lines = linesOf(t, frame.width * t.width);
  const c = measuring!;
  const pad = t.size * (t.box > 0 ? 0.4 : 0.1);
  return { lines, pad, w: Math.max(t.size, ...lines.map((l) => c.measureText(l).width)) + pad * 2, h: lines.length * t.size * t.lineHeight + pad * 2 };
}

// Drawn around 0, 0.
export function drawTitle(c: CanvasRenderingContext2D, t: Title, frame: { width: number }) {
  const { lines, pad, w, h } = titleSize(t, frame);
  if (t.box > 0) {
    c.save();
    c.globalAlpha *= t.box;
    c.fillStyle = t.boxColor;
    c.beginPath();
    c.roundRect(-w / 2, -h / 2, w, h, t.size * 0.12);
    c.fill();
    c.restore();
  }
  c.font = fontOf(t);
  c.textAlign = t.align;
  c.textBaseline = "middle";
  c.lineJoin = "round";
  const x = t.align === "left" ? -w / 2 + pad : t.align === "right" ? w / 2 - pad : 0;
  if (t.shadow > 0) {
    c.shadowColor = `rgb(0 0 0 / ${t.shadow})`; /* lint-allow: drawn in the video */
    c.shadowBlur = t.size * 0.15;
    c.shadowOffsetY = t.size * 0.04;
  }
  lines.forEach((line, i) => {
    const y = -h / 2 + pad + (i + 0.5) * t.size * t.lineHeight;
    if (t.outline > 0) {
      c.strokeStyle = t.outlineColor;
      c.lineWidth = t.size * t.outline * 2;
      c.strokeText(line, x, y);
    }
    c.fillStyle = t.color;
    c.fillText(line, x, y);
  });
}
