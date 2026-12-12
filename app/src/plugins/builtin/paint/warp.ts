// The warp tool: pushes, swells, pinches or twirls a layer's pixels under the brush. A stroke keeps, for every pixel,
// where in the layer it is taken from, so going over a place again doesn't blur it further.
import { makeCanvas, type Region } from "./raster";

export const warpModes = [
  { value: "push", label: "Push" }, { value: "grow", label: "Swell" }, { value: "shrink", label: "Pinch" },
  { value: "left", label: "Twirl left" }, { value: "right", label: "Twirl right" },
] as const;
export type WarpMode = (typeof warpModes)[number]["value"];
type Point = { x: number; y: number };

// How much one step swells, pinches or twirls at full strength.
const growStep = 0.06;
const turnStep = 0.09;

export class WarpField {
  private readonly dx: Float32Array;
  private readonly dy: Float32Array;

  constructor(readonly w: number, readonly h: number) {
    this.dx = new Float32Array(w * h);
    this.dy = new Float32Array(w * h);
  }

  // One step of the brush at `at`; `by` is how far the pointer moved, for pushing. Returns the part that changed.
  step(mode: WarpMode, at: Point, radius: number, strength: number, by: Point = { x: 0, y: 0 }): Region | null {
    const x0 = Math.max(0, Math.floor(at.x - radius));
    const y0 = Math.max(0, Math.floor(at.y - radius));
    const x1 = Math.min(this.w, Math.ceil(at.x + radius));
    const y1 = Math.min(this.h, Math.ceil(at.y + radius));
    if (x1 <= x0 || y1 <= y0) return null;
    const bw = x1 - x0;
    const nextX = new Float32Array(bw * (y1 - y0));
    const nextY = new Float32Array(nextX.length);
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const rx = x + 0.5 - at.x;
      const ry = y + 0.5 - at.y;
      const away = (rx * rx + ry * ry) / (radius * radius);
      const k = away >= 1 ? 0 : (1 - away) ** 2 * strength;
      let sx = 0;
      let sy = 0;
      if (mode === "push") [sx, sy] = [-by.x * k, -by.y * k];
      else if (mode === "grow") [sx, sy] = [-rx * growStep * k, -ry * growStep * k];
      else if (mode === "shrink") [sx, sy] = [rx * growStep * k, ry * growStep * k];
      else {
        const angle = turnStep * k * (mode === "left" ? 1 : -1);
        sx = rx * Math.cos(angle) - ry * Math.sin(angle) - rx;
        sy = rx * Math.sin(angle) + ry * Math.cos(angle) - ry;
      }
      const i = (y - y0) * bw + x - x0;
      nextX[i] = this.sample(this.dx, x + sx, y + sy) + sx;
      nextY[i] = this.sample(this.dy, x + sx, y + sy) + sy;
    }
    for (let y = y0; y < y1; y++) {
      this.dx.set(nextX.subarray((y - y0) * bw, (y - y0 + 1) * bw), y * this.w + x0);
      this.dy.set(nextY.subarray((y - y0) * bw, (y - y0 + 1) * bw), y * this.w + x0);
    }
    return { x: x0, y: y0, w: bw, h: y1 - y0 };
  }

  private sample(values: Float32Array, x: number, y: number): number {
    const cx = Math.min(this.w - 1, Math.max(0, x));
    const cy = Math.min(this.h - 1, Math.max(0, y));
    const [x0, y0] = [Math.floor(cx), Math.floor(cy)];
    const [x1, y1] = [Math.min(this.w - 1, x0 + 1), Math.min(this.h - 1, y0 + 1)];
    const [tx, ty] = [cx - x0, cy - y0];
    return (values[y0 * this.w + x0]! * (1 - tx) + values[y0 * this.w + x1]! * tx) * (1 - ty)
      + (values[y1 * this.w + x0]! * (1 - tx) + values[y1 * this.w + x1]! * tx) * ty;
  }

  // The warped pixels of a part, from the layer as it was (RGBA, w x h). Not `smooth`: whole pixels, for pixel art.
  draw(source: Uint8ClampedArray, r: Region, smooth: boolean): Uint8ClampedArray<ArrayBuffer> {
    const out = new Uint8ClampedArray(r.w * r.h * 4);
    for (let y = 0; y < r.h; y++) for (let x = 0; x < r.w; x++) {
      const i = (r.y + y) * this.w + r.x + x;
      const o = (y * r.w + x) * 4;
      const px = r.x + x + this.dx[i]!;
      const py = r.y + y + this.dy[i]!;
      const x0 = smooth ? Math.floor(px) : Math.round(px);
      const y0 = smooth ? Math.floor(py) : Math.round(py);
      const tx = smooth ? px - x0 : 0;
      const ty = smooth ? py - y0 : 0;
      let [red, green, blue, alpha] = [0, 0, 0, 0];
      for (let c = 0; c < 4; c++) {
        const qx = x0 + (c & 1);
        const qy = y0 + (c >> 1);
        const share = (c & 1 ? tx : 1 - tx) * (c >> 1 ? ty : 1 - ty);
        if (!share || qx < 0 || qy < 0 || qx >= this.w || qy >= this.h) continue;
        const s = (qy * this.w + qx) * 4;
        const a = source[s + 3]! * share;
        red += source[s]! * a;
        green += source[s + 1]! * a;
        blue += source[s + 2]! * a;
        alpha += a;
      }
      if (!alpha) continue;
      out[o] = red / alpha;
      out[o + 1] = green / alpha;
      out[o + 2] = blue / alpha;
      out[o + 3] = alpha;
    }
    return out;
  }
}

export class WarpStroke {
  readonly work: HTMLCanvasElement;
  dirty: Region | null = null;
  private readonly source: Uint8ClampedArray;
  private readonly field: WarpField;
  private last: (Point & { pressure: number }) | null = null;

  constructor(layer: HTMLCanvasElement, private readonly o: { mode: WarpMode; size: number; strength: number; smooth: boolean }) {
    this.work = makeCanvas(layer.width, layer.height);
    this.work.getContext("2d", { willReadFrequently: true })!.drawImage(layer, 0, 0);
    this.source = layer.getContext("2d")!.getImageData(0, 0, layer.width, layer.height).data;
    this.field = new WarpField(layer.width, layer.height);
  }

  add(p: Point & { pressure: number }) {
    const from = this.last;
    this.last = p;
    if (!from) return this.hold();
    if (this.o.mode !== "push") return;
    // Long moves in short steps, each within the brush.
    const steps = Math.max(1, Math.ceil(Math.hypot(p.x - from.x, p.y - from.y) / Math.max(1, this.o.size / 8)));
    const by = { x: (p.x - from.x) / steps, y: (p.y - from.y) / steps };
    for (let i = 1; i <= steps; i++) this.apply({ x: from.x + by.x * i, y: from.y + by.y * i }, p.pressure, by);
  }

  // Swelling, pinching and twirling go by how long the pointer is pressed: called over and over while it is.
  hold() {
    if (this.last && this.o.mode !== "push") this.apply(this.last, this.last.pressure);
  }

  private apply(at: Point, pressure: number, by?: Point) {
    const r = this.field.step(this.o.mode, at, Math.max(1, this.o.size / 2), this.o.strength * pressure, by);
    if (!r) return;
    this.work.getContext("2d")!.putImageData(new ImageData(this.field.draw(this.source, r, this.o.smooth), r.w, r.h), r.x, r.y);
    const d = this.dirty;
    this.dirty = !d ? r : {
      x: Math.min(d.x, r.x), y: Math.min(d.y, r.y),
      w: Math.max(d.x + d.w, r.x + r.w) - Math.min(d.x, r.x), h: Math.max(d.y + d.h, r.y + r.h) - Math.min(d.y, r.y),
    };
  }
}
