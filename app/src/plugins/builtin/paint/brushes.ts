// Brushes: a tip (its alpha is the brush's shape and texture) stamped along the stroke as dabs. Built-in tips are
// drawn here; installed ones are images (from a file, or an icon from the brush browser). Pixel brushes stamp whole
// pixels with no smoothing, for pixel art.
import { hexToRgb, hsvToRgb, rgbToHex, rgbToHsv } from "../../../ui/color";
import type { Modifiers } from "./modifiers";
import { applied, placements, unchanged, type Matrix } from "./symmetry";

export type TipKind = "round" | "chalk" | "charcoal" | "spray" | "bristle" | "pencil" | "flat" | "image" | "pixel-square" | "pixel-round";

export interface BrushSettings {
  tip: TipKind;
  hardness: number;       // round tips: how far in the edge starts to fade, 0..1
  spacing: number;        // between dabs, a fraction of the size
  flow: number;           // each dab's opacity, 0..1
  pressureSize: boolean;
  pressureFlow: boolean;
  minSize: number;        // the size at no pressure, a fraction of the size
  sizeJitter: number;     // 0..1
  scatter: number;        // dabs move off the line by up to this times the size
  angleJitter: number;    // 0..1 of a full turn
  followDirection: boolean;
  angle: number;          // degrees
  roundness: number;      // 0..1, squashes the tip
  spraySpeed?: number;
  sprayPressure?: number;
  bend?: number;
  smoothing: number;      // 0..1, the stroke trails the pointer to steady it
}

export interface Brush {
  key: string;            // "builtin:<name>" or "installed:<id>"
  name: string;
  settings: BrushSettings;
  tipUrl?: string;        // an image tip's PNG
  installedId?: number;
}

export const defaultSettings: BrushSettings = {
  tip: "round", hardness: 0.9, spacing: 0.12, flow: 1, pressureSize: true, pressureFlow: false, minSize: 0.15,
  sizeJitter: 0, scatter: 0, angleJitter: 0, followDirection: false, angle: 0, roundness: 1, smoothing: 0.2, spraySpeed: 0, sprayPressure: 0, bend: 0,
};

const brush = (name: string, settings: Partial<BrushSettings>): Brush => ({
  key: `builtin:${name.toLowerCase().replace(/\s+/g, "-")}`, name, settings: { ...defaultSettings, ...settings },
});

export const builtInBrushes: Brush[] = [
  brush("Round", { hardness: 0.95 }),
  brush("Soft round", { hardness: 0.1, flow: 0.6, pressureSize: false, pressureFlow: true }),
  brush("Airbrush", { hardness: 0, flow: 0.08, spacing: 0.05, pressureSize: false, pressureFlow: true, smoothing: 0.1 }),
  brush("Ink", { hardness: 1, minSize: 0.05, smoothing: 0.45, spacing: 0.06 }),
  brush("Pencil", { tip: "pencil", spacing: 0.15, flow: 0.9, pressureFlow: true, minSize: 0.6 }),
  brush("Chalk", { tip: "chalk", spacing: 0.2, angleJitter: 1, pressureFlow: true, minSize: 0.5 }),
  brush("Charcoal", { tip: "charcoal", spacing: 0.15, followDirection: true, pressureFlow: true, minSize: 0.5 }),
  brush("Spray", { tip: "spray", spacing: 0.3, angleJitter: 1, scatter: 0.2, pressureSize: false, pressureFlow: true }),
  brush("Bristle", { tip: "bristle", spacing: 0.08, followDirection: true, flow: 0.7, minSize: 0.4 }),
  brush("Flat marker", { tip: "flat", spacing: 0.06, angle: 45, roundness: 0.25, hardness: 0.9, pressureSize: false }),
  brush("Pixel", { tip: "pixel-square", spacing: 1, pressureSize: false, smoothing: 0 }),
  brush("Pixel round", { tip: "pixel-round", spacing: 1, pressureSize: false, smoothing: 0 }),
];

export const isPixelTip = (s: BrushSettings) => s.tip === "pixel-square" || s.tip === "pixel-round";

export function parseSettings(text: string): BrushSettings {
  try {
    return { ...defaultSettings, ...(JSON.parse(text) as Partial<BrushSettings>) };
  } catch {
    return { ...defaultSettings };
  }
}

// A seeded random, so a built-in tip looks the same every time and on every device.
function random(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const tipSize = 128;
const canvas = (w: number, h: number): HTMLCanvasElement => Object.assign(document.createElement("canvas"), { width: w, height: h });

// A built-in tip's alpha mask, `tipSize` square.
function drawTip(s: BrushSettings): HTMLCanvasElement {
  const c = canvas(tipSize, tipSize);
  const ctx = c.getContext("2d")!;
  const r = tipSize / 2;
  const rand = random(s.tip.length * 7919 + 17);
  const round = (hardness: number) => {
    const g = ctx.createRadialGradient(r, r, 0, r, r, r);
    g.addColorStop(0, "rgba(0,0,0,1)");
    g.addColorStop(Math.min(0.999, Math.max(0, hardness)), "rgba(0,0,0,1)");
    g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, tipSize, tipSize);
  };
  const grain = (keep: (x: number, y: number, n: number) => number) => {
    const img = ctx.getImageData(0, 0, tipSize, tipSize);
    for (let y = 0; y < tipSize; y++) for (let x = 0; x < tipSize; x++) {
      const i = (y * tipSize + x) * 4 + 3;
      img.data[i] = Math.round(img.data[i] * Math.max(0, Math.min(1, keep(x, y, rand()))));
    }
    ctx.putImageData(img, 0, 0);
  };
  const dots = (count: number, size: number, spread: number) => {
    ctx.fillStyle = "#000";
    for (let i = 0; i < count; i++) {
      const a = rand() * Math.PI * 2;
      const d = Math.sqrt(rand()) * r * spread;
      ctx.globalAlpha = 0.5 + rand() * 0.5;
      ctx.beginPath();
      ctx.arc(r + Math.cos(a) * d, r + Math.sin(a) * d, size * (0.5 + rand()), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  };
  switch (s.tip) {
    case "pencil":
      round(0.85);
      grain((_x, _y, n) => 0.35 + n * 0.65);
      break;
    case "chalk":
      round(0.7);
      grain((_x, _y, n) => (n > 0.45 ? 1 : n * 0.6));
      break;
    case "charcoal": {
      round(0.6);
      const streaks = Array.from({ length: tipSize }, () => 0.3 + rand() * 0.7);
      grain((_x, y, n) => streaks[y] * (0.6 + n * 0.4));
      break;
    }
    case "spray":
      dots(140, 1.6, 0.95);
      break;
    case "bristle":
      dots(18, 9, 0.8);
      break;
    default:
      round(s.hardness);
  }
  return c;
}

// The alpha mask of an image: its alpha, or for an opaque image its darkness (dark paints), so a black-on-white
// scan works as a tip.
export function maskFromImage(image: CanvasImageSource, width: number, height: number): HTMLCanvasElement {
  const side = Math.max(width, height);
  const c = canvas(tipSize, tipSize);
  const ctx = c.getContext("2d")!;
  const k = tipSize / side;
  ctx.drawImage(image, (tipSize - width * k) / 2, (tipSize - height * k) / 2, width * k, height * k);
  const img = ctx.getImageData(0, 0, tipSize, tipSize);
  let opaque = true;
  for (let i = 3; i < img.data.length; i += 4) if (img.data[i] < 250) { opaque = false; break; }
  for (let i = 0; i < img.data.length; i += 4) {
    const alpha = opaque ? 255 - (img.data[i] * 0.299 + img.data[i + 1] * 0.587 + img.data[i + 2] * 0.114) : img.data[i + 3];
    img.data[i] = img.data[i + 1] = img.data[i + 2] = 0;
    img.data[i + 3] = alpha;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

const masks = new Map<string, HTMLCanvasElement | Promise<HTMLCanvasElement>>();

// The brush's tip mask, drawn or loaded once.
export function tipMask(b: Brush): HTMLCanvasElement | Promise<HTMLCanvasElement> {
  const key = b.tipUrl ? `url:${b.tipUrl}` : `${b.settings.tip}:${b.settings.hardness}`;
  const known = masks.get(key);
  if (known) return known;
  if (b.settings.tip !== "image" || !b.tipUrl) {
    const drawn = drawTip(b.settings);
    masks.set(key, drawn);
    return drawn;
  }
  const loading = new Promise<HTMLCanvasElement>((done, fail) => {
    const img = new Image();
    img.onload = () => {
      const mask = canvas(img.width, img.height);
      mask.getContext("2d")!.drawImage(img, 0, 0);
      masks.set(key, mask);
      done(mask);
    };
    img.onerror = () => fail(new Error("The brush's tip couldn't be loaded."));
    img.src = b.tipUrl!;
  });
  masks.set(key, loading);
  return loading;
}

export interface StrokePoint {
  x: number;
  y: number;
  pressure: number;
}

export interface DirtyRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export function variedColor(color: string, m: Pick<Modifiers, "hue" | "brightness" | "saturation">, rand: () => number) {
  const { h, s, v } = rgbToHsv(hexToRgb(color));
  const vary = (amount: number) => (rand() * 2 - 1) * amount;
  const clamp = (value: number) => Math.max(0, Math.min(1, value));
  return rgbToHex(hsvToRgb({ h: (h + vary(m.hue) * 180 + 360) % 360, s: clamp(s + vary(m.saturation)), v: clamp(v + vary(m.brightness)) }));
}

// The buffer holds the stroke at full strength. Layer compositing applies stroke opacity.
export class StrokeRenderer {
  private distance = 0;
  private lastDab?: { x: number; y: number };
  private strokeColor?: string;
  private tint?: string;
  private carried?: number[];
  private sampleTime = performance.now();
  private speed = 0;
  private heading = 0;

  private paint(p: { x: number; y: number }, pressure: number) {
    const m = this.options;
    if (!m) return { load: 1, color: this.color };
    const travel = this.lastDab ? Math.hypot(p.x - this.lastDab.x, p.y - this.lastDab.y) : 0;
    this.distance += travel;
    this.lastDab = p;
    let load = m.reservoir ? Math.max(0, 1 - this.distance / (this.size * m.capacity)) : 1;
    if (m.canvas && m.dryBrush) load *= 1 - m.dryBrush * (1 - pressure * load);
    let color = this.color;
    if (m.dynamics) {
      if (!this.strokeColor || m.perDab) this.strokeColor = variedColor(color, m, this.rand);
      color = this.strokeColor;
    }
    if (m.mix && m.drag && this.source) {
      const rgb = hexToRgb(color);
      const channels = [rgb.r, rgb.g, rgb.b];
      if (this.carried) {
        const mixed = channels.map((v, i) => v + (this.carried![i] - v) * m.drag);
        color = rgbToHex({ r: mixed[0], g: mixed[1], b: mixed[2] });
      }
      const pixel = this.source.getImageData(Math.floor(p.x), Math.floor(p.y), 1, 1).data;
      const pickup = this.carried ? Math.min(1, travel / this.size) : 1;
      this.carried ??= channels;
      for (let i = 0; i < 3; i++) {
        const target = channels[i] + (pixel[i] - channels[i]) * pixel[3] / 255;
        this.carried[i] += (target - this.carried[i]) * pickup;
      }
    }
    return { color, load };
  }

  readonly dirty: DirtyRect = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  private colored: HTMLCanvasElement | null = null;
  private last: StrokePoint | null = null;
  private smooth: StrokePoint | null = null;
  private carry = 0;
  private rand = random(Date.now());
  private pixels: { x: number; y: number }[] = [];
  private painted = new Map<string, number>();
  private readonly s: BrushSettings;
  private readonly pixelCells: [number, number][];
  private readonly span: number;

  // `copies` paints the stroke again through each transform (symmetry), `wrap` brings what leaves the picture in on the
  // other side (tiled pictures).
  constructor(private readonly ctx: CanvasRenderingContext2D, b: Brush, mask: HTMLCanvasElement | null, private readonly color: string, private readonly size: number,
    private readonly copies: Matrix[] = [unchanged], private readonly wrap: { w: number; h: number } | null = null,
    private readonly options?: Modifiers, private readonly source?: CanvasRenderingContext2D | null) {
    this.s = b.settings;
    if (mask) {
      this.colored = canvas(mask.width, mask.height);
      const c = this.colored.getContext("2d")!;
      c.fillStyle = color;
      c.fillRect(0, 0, mask.width, mask.height);
      c.globalCompositeOperation = "destination-in";
      c.drawImage(mask, 0, 0);
    }
    this.span = Math.max(1, Math.round(size));
    this.pixelCells = pixelCells(this.span, this.s.tip === "pixel-round");
  }

  add(p: StrokePoint) {
    if (isPixelTip(this.s)) return this.addPixel(p);
    const k = 1 - Math.min(0.95, this.s.smoothing);
    this.smooth = this.smooth ? { x: this.smooth.x + (p.x - this.smooth.x) * k, y: this.smooth.y + (p.y - this.smooth.y) * k, pressure: p.pressure } : p;
    const at = this.smooth;
    if (!this.last) {
      this.dab(at, 0);
      this.last = at;
      return;
    }
    const from = this.last;
    const dx = at.x - from.x;
    const dy = at.y - from.y;
    const length = Math.hypot(dx, dy);
    if (this.s.tip === "spray") {
      const now = performance.now();
      this.speed = Math.min(1, length / Math.max(1, now - this.sampleTime));
      this.sampleTime = now;
    }
    const direction = Math.atan2(dy, dx);
    let travelled = this.carry;
    while (true) {
      const pressure = from.pressure + (at.pressure - from.pressure) * Math.min(1, travelled / Math.max(length, 1e-6));
      const step = Math.max(0.5, this.dabSize(pressure) * this.s.spacing);
      if (travelled + step > length) {
        this.carry = travelled - length;
        break;
      }
      travelled += step;
      const t = travelled / length;
      this.dab({ x: from.x + dx * t, y: from.y + dy * t, pressure }, direction);
    }
    if (length === 0) this.carry = 0;
    this.last = at;
  }

  // Ends the stroke where the pointer is, so smoothing doesn't leave it short.
  finish(p: StrokePoint | null) {
    if (!p || isPixelTip(this.s) || !this.smooth) return;
    const keep = this.s.smoothing;
    this.s.smoothing = 0;
    this.add(p);
    this.s.smoothing = keep;
  }

  replenish(p: StrokePoint) {
    if (isPixelTip(this.s)) this.stamp({ x: Math.floor(p.x), y: Math.floor(p.y) }, 1);
    else this.dab(p, 0);
  }

  consumePaint() {
    this.painted.clear();
    this.pixels = [];
    Object.assign(this.dirty, { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity });
  }

  private dabSize(pressure: number) {
    return this.s.pressureSize ? this.size * (this.s.minSize + (1 - this.s.minSize) * pressure) : this.size;
  }

  private dab(p: StrokePoint, direction: number) {
    if (!this.colored) return;
    const { color, load } = this.paint(p, p.pressure);
    if (!load) return;
    if (color !== (this.tint ?? this.color)) {
      const tint = this.colored.getContext("2d")!;
      tint.globalCompositeOperation = "source-in";
      tint.fillStyle = color;
      tint.fillRect(0, 0, this.colored.width, this.colored.height);
      this.tint = color;
    }
    let size = this.dabSize(p.pressure) * (1 - this.s.sizeJitter * this.rand());
    if (size < 0.3) size = 0.3;
    const spray = this.s.tip === "spray" ? (this.s.spraySpeed ?? 0) * this.speed + (this.s.sprayPressure ?? 0) * (1 - p.pressure) : 0;
    size /= 1 + spray;
    const off = (this.s.scatter + spray * 0.5) * this.size;
    const bend = this.s.tip === "bristle" ? (this.s.bend ?? 0) * Math.sin(direction - this.heading) : 0;
    if (this.s.bend) this.heading += Math.atan2(Math.sin(direction - this.heading), Math.cos(direction - this.heading)) * 0.25;
    const x = p.x + (this.rand() * 2 - 1) * off;
    const y = p.y + (this.rand() * 2 - 1) * off;
    const angle = (this.s.angle * Math.PI) / 180 + (this.s.followDirection ? direction : 0) + (this.rand() * 2 - 1) * Math.PI * this.s.angleJitter;
    const ctx = this.ctx;
    const reach = size * (0.5 + Math.abs(bend)) + 1;
    for (const { matrix, box } of placements(this.copies, { x0: x - reach, y0: y - reach, x1: x + reach, y1: y + reach }, this.wrap)) {
      ctx.save();
      ctx.globalAlpha = Math.max(0, Math.min(1, load * this.s.flow * (this.s.pressureFlow ? p.pressure : 1)));
      ctx.transform(...matrix);
      ctx.translate(x, y);
      ctx.rotate(angle);
      if (bend) ctx.transform(1, bend * 0.5, 0, 1 + Math.abs(bend), 0, 0);
      ctx.scale(1, Math.max(0.05, this.s.roundness));
      ctx.drawImage(this.colored, -size / 2, -size / 2, size, size);
      ctx.restore();
      this.grow(box.x0, box.y0, box.x1, box.y1);
    }
  }

  // Whole pixels along the line between samples, with the corners of one-pixel lines left out ("pixel perfect").
  private addPixel(p: StrokePoint) {
    const to = { x: Math.floor(p.x), y: Math.floor(p.y) };
    const from = this.last ? { x: Math.floor(this.last.x), y: Math.floor(this.last.y) } : to;
    this.last = p;
    for (const cell of lineCells(from.x, from.y, to.x, to.y)) {
      const prev = this.pixels[this.pixels.length - 1];
      if (prev && prev.x === cell.x && prev.y === cell.y) continue;
      this.pixels.push(cell);
      this.stamp(cell, 1, p.pressure);
      const n = this.pixels.length;
      if (this.span === 1 && n >= 3) {
        const [a, b, c] = this.pixels.slice(n - 3);
        if (Math.abs(a.x - c.x) === 1 && Math.abs(a.y - c.y) === 1 && (b.x === a.x || b.y === a.y)) {
          this.stamp(b, -1);
          this.pixels.splice(n - 2, 1);
        }
      }
    }
  }

  private stamp(cell: { x: number; y: number }, change: 1 | -1, pressure = 1) {
    const { color, load } = change > 0 ? this.paint(cell, pressure) : { color: this.color, load: 1 };
    const ctx = this.ctx;
    const half = Math.floor(this.span / 2);
    for (const m of this.copies) for (const [dx, dy] of this.pixelCells) {
      // Rounded a little up, so a pixel's middle that a turn puts just short of a whole number stays in its pixel.
      const at = applied(m, { x: cell.x + dx - half + 0.5, y: cell.y + dy - half + 0.5 });
      let x = Math.floor(at.x + 1e-6);
      let y = Math.floor(at.y + 1e-6);
      if (this.wrap) {
        x = ((x % this.wrap.w) + this.wrap.w) % this.wrap.w;
        y = ((y % this.wrap.h) + this.wrap.h) % this.wrap.h;
      }
      const key = `${x},${y}`;
      const count = (this.painted.get(key) ?? 0) + change;
      this.painted.set(key, count);
      if (change > 0 && count === 1) {
        ctx.fillStyle = color;
        ctx.globalAlpha = load;
        ctx.fillRect(x, y, 1, 1);
        ctx.globalAlpha = 1;
      } else if (change < 0 && count === 0) ctx.clearRect(x, y, 1, 1);
      this.grow(x, y, x + 1, y + 1);
    }
  }

  private grow(x0: number, y0: number, x1: number, y1: number) {
    const d = this.dirty;
    d.x0 = Math.min(d.x0, Math.floor(x0));
    d.y0 = Math.min(d.y0, Math.floor(y0));
    d.x1 = Math.max(d.x1, Math.ceil(x1));
    d.y1 = Math.max(d.y1, Math.ceil(y1));
  }
}

// The cells of an n by n pixel brush, square or round.
export function pixelCells(n: number, round: boolean): [number, number][] {
  const cells: [number, number][] = [];
  const c = (n - 1) / 2;
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++)
    if (!round || n <= 2 || Math.hypot(x - c, y - c) <= n / 2 - 0.25) cells.push([x, y]);
  return cells;
}

// The pixels of a line (Bresenham).
export function lineCells(x0: number, y0: number, x1: number, y1: number): { x: number; y: number }[] {
  const cells: { x: number; y: number }[] = [];
  const dx = Math.abs(x1 - x0);
  const dy = -Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  let x = x0;
  let y = y0;
  for (;;) {
    cells.push({ x, y });
    if (x === x1 && y === y1) break;
    const e2 = 2 * err;
    if (e2 >= dy) {
      err += dy;
      x += sx;
    }
    if (e2 <= dx) {
      err += dx;
      y += sy;
    }
  }
  return cells;
}

// Where a steadied brush goes when the pointer moves: it is pulled along on a string of this length.
export function pulled(brush: { x: number; y: number }, pointer: { x: number; y: number }, length: number): { x: number; y: number } {
  const away = Math.hypot(pointer.x - brush.x, pointer.y - brush.y);
  if (away <= length) return brush;
  const k = (away - length) / away;
  return { x: brush.x + (pointer.x - brush.x) * k, y: brush.y + (pointer.y - brush.y) * k };
}
