// Dodge, burn and sharpen: brushes that lighten, darken or crispen the pixels there. A stroke keeps how much each pixel
// got and works from the layer as it was before, so going over a place again adds up without rounding it off.
import { pixelCells } from "./brushes";
import { makeCanvas, type Region } from "./raster";
import { Dabs, extended, joined, type BrushPoint } from "./retouch";

export type ToneKind = "dodge" | "burn" | "sharpen";
export const toneRanges = [{ value: "shadows", label: "Shadows" }, { value: "midtones", label: "Midtones" }, { value: "highlights", label: "Highlights" }] as const;
export type ToneRange = (typeof toneRanges)[number]["value"];
export interface ToneOptions {
  size: number;
  strength: number;
  range: ToneRange;
  // Changes only how light a color is; otherwise each channel by itself, which also changes how strong it is.
  keepColor: boolean;
  // How wide the details are that sharpening brings out, in pixels.
  detail: number;
  pressure: boolean;
  hard: boolean;
}

// A value from 0 to 1 lightened or darkened by `amount`, most in the range.
export function toned(v: number, kind: "dodge" | "burn", range: ToneRange, amount: number): number {
  const third = amount / 3;
  if (range === "midtones") return v ** (kind === "dodge" ? 1 / (1 + amount) : 1 + amount);
  if (range === "highlights") return Math.min(1, v * (kind === "dodge" ? 1 + third : 1 - third));
  return kind === "dodge" ? third + v * (1 - third) : Math.max(0, (v - third) / (1 - third));
}

// Changes one pixel of `data` in place.
export function tonePixel(data: Uint8ClampedArray, i: number, kind: "dodge" | "burn", range: ToneRange, amount: number, keepColor: boolean) {
  const rgb = [data[i]! / 255, data[i + 1]! / 255, data[i + 2]! / 255];
  let out: number[];
  if (!keepColor) out = rgb.map((v) => toned(v, kind, range, amount));
  else {
    const light = rgb[0]! * 0.299 + rgb[1]! * 0.587 + rgb[2]! * 0.114;
    const next = toned(light, kind, range, amount);
    // Nearly black colors get gray added rather than their faint tint made strong.
    const times = light > 0 ? Math.min(2, next / light) : 0;
    out = rgb.map((v) => v * times + next - light * times);
    const top = Math.max(...out);
    if (top > 1) out = out.map((v) => next + ((v - next) * (1 - next)) / (top - next));
  }
  for (let c = 0; c < 3; c++) data[i + c] = out[c]! * 255;
}

const tileSide = 256;
const sharpest = 2.5;
interface Tile { x: number; y: number; before: Uint8ClampedArray; soft: Uint8ClampedArray | null; amount: Float32Array; image: ImageData }

export class ToneStroke {
  dirty: Region | null = null;
  readonly work: HTMLCanvasElement;
  private readonly side: number;
  private readonly dab: Float32Array;
  private readonly dabs: Dabs;
  private readonly tiles = new Map<number, Tile>();

  constructor(private readonly layer: HTMLCanvasElement, readonly kind: ToneKind, private readonly options: ToneOptions) {
    this.work = makeCanvas(layer.width, layer.height);
    this.work.getContext("2d")!.drawImage(layer, 0, 0);
    const side = this.side = Math.max(options.hard ? 1 : 2, Math.ceil(options.size));
    this.dab = new Float32Array(side * side);
    if (options.hard) for (const [x, y] of pixelCells(side, true)) this.dab[y * side + x] = 1;
    else for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
      const away = Math.hypot(x + 0.5 - side / 2, y + 0.5 - side / 2) / (side / 2);
      this.dab[y * side + x] = away >= 1 ? 0 : away < 0.5 ? 1 - away * 0.4 : (1 - away) * 1.6;
    }
    this.dabs = new Dabs(side, (p) => this.stamp(p));
  }

  add(p: BrushPoint) {
    this.dabs.add(p);
  }

  private tile(column: number, row: number): Tile {
    const key = row * 10000 + column;
    let tile = this.tiles.get(key);
    if (tile) return tile;
    const [x, y] = [column * tileSide, row * tileSide];
    const w = Math.min(tileSide, this.layer.width - x);
    const h = Math.min(tileSide, this.layer.height - y);
    const image = this.layer.getContext("2d")!.getImageData(x, y, w, h);
    let soft: Uint8ClampedArray | null = null;
    if (this.kind === "sharpen") {
      const margin = Math.ceil(this.options.detail * 3);
      const c = makeCanvas(w, h).getContext("2d")!;
      c.filter = `blur(${this.options.detail}px)`;
      c.drawImage(extended(this.layer, x - margin, y - margin, tileSide + margin * 2), -margin, -margin);
      soft = c.getImageData(0, 0, w, h).data;
    }
    tile = { x, y, before: image.data.slice(), soft, amount: new Float32Array(w * h), image };
    this.tiles.set(key, tile);
    return tile;
  }

  private stamp(p: BrushPoint) {
    const { strength, pressure, range, keepColor } = this.options;
    const { side, kind } = this;
    const left = Math.round(p.x - side / 2);
    const top = Math.round(p.y - side / 2);
    // About five dabs go over a pixel in one pass, which together give the strength.
    const each = 1 - (1 - Math.min(1, strength * (pressure ? p.pressure : 1))) ** 0.2;
    const x0 = Math.max(0, left);
    const y0 = Math.max(0, top);
    const x1 = Math.min(this.layer.width, left + side);
    const y1 = Math.min(this.layer.height, top + side);
    if (x1 <= x0 || y1 <= y0) return;
    const work = this.work.getContext("2d")!;
    for (let row = Math.floor(y0 / tileSide); row * tileSide < y1; row++) for (let column = Math.floor(x0 / tileSide); column * tileSide < x1; column++) {
      const t = this.tile(column, row);
      const { width, height, data } = t.image;
      const [fromX, fromY, toX, toY] = [Math.max(x0, t.x), Math.max(y0, t.y), Math.min(x1, t.x + width), Math.min(y1, t.y + height)];
      for (let y = fromY; y < toY; y++) for (let x = fromX; x < toX; x++) {
        const add = this.dab[(y - top) * side + x - left]! * each;
        const at = (y - t.y) * width + x - t.x;
        const i = at * 4;
        if (!add || !t.before[i + 3]) continue;
        const amount = t.amount[at] = 1 - (1 - t.amount[at]!) * (1 - add);
        for (let c = 0; c < 3; c++) {
          const v = t.before[i + c]!;
          data[i + c] = t.soft ? v + (v - t.soft[i + c]!) * sharpest * amount : v;
        }
        if (kind !== "sharpen") tonePixel(data, i, kind, range, amount, keepColor);
      }
      work.putImageData(t.image, t.x, t.y, fromX - t.x, fromY - t.y, toX - fromX, toY - fromY);
    }
    this.dirty = joined(this.dirty, { x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
  }
}
