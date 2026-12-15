import type { Region } from "./raster";

export const fluidDefaults = { water: 1, pickup: 0.2, gravityStrength: 1, textureStrength: 1, granulation: 0, bloom: 0, edgeDarkening: 0 };

const mass = 0, red = 1, green = 2, blue = 3, depth = 4;
const dry = 5, moisture = 9, east = 10, south = 11, resistance = 12;
const adhesion = 13, fields = 14;

function fiber(x: number, y: number) {
  const n = Math.imul(x, 15485863) ^ Math.imul(y, 32452843);
  return (Math.imul(n ^ (n >>> 13), 1597334677) >>> 0) / 4294967296;
}

// A thin liquid film. Each cell stores water, suspended and bound pigment, and fluxes on its right and bottom faces.
export class PaintFluid {
  private readonly cells: Float32Array;
  private underlying?: Uint8ClampedArray;

  setUnderlying(pixels: Uint8ClampedArray) {
    this.underlying = pixels;
  }
  private readonly delta: Float32Array;
  private readonly scale: Float32Array;
  private left: number;
  private top: number;
  private right = 0;
  private bottom = 0;

  constructor(readonly width: number, readonly height: number, readonly wet: boolean, readonly gravity: boolean, texture: boolean,
    private readonly settings = fluidDefaults) {
    const count = width * height;
    this.cells = new Float32Array(count * fields);
    this.delta = new Float32Array(count * 5);
    this.scale = new Float32Array(count);
    this.left = width;
    this.top = height;
    for (let i = 0; i < count; i++) {
      const x = i % width, y = Math.floor(i / width);
      this.cells[i * fields + adhesion] = 0.12 + 1.55 * fiber(x >> 2, y >> 5) + 0.25 * fiber(x, y >> 2);
      const weave = texture && (x % 4 === 0 || y % 4 === 0) ? 0.25 * settings.textureStrength : 0;
      this.cells[i * fields + resistance] = 0.15 + 0.45 * fiber(x, y) + 0.3 * fiber(x >> 2, y >> 2) + weave;
    }
  }

  get bounds(): Region | null {
    if (this.right <= this.left) return null;
    return { x: this.left, y: this.top, w: this.right - this.left, h: this.bottom - this.top };
  }

  deposit(x: number, y: number, amount: number, r: number, g: number, b: number) {
    if (amount <= 0) return;
    const i = (y * this.width + x) * fields;
    const s = this.cells;
    this.left = Math.min(this.left, x);
    this.top = Math.min(this.top, y);
    this.right = Math.max(this.right, x + 1);
    this.bottom = Math.max(this.bottom, y + 1);
    const load = amount * (this.wet ? 0.95 : 1.8);
    s[i + depth] += amount * (this.wet ? 2.8 * this.settings.water : 2);
    s[i] += load;
    s[i + red] += load * r;
    s[i + green] += load * g;
    s[i + blue] += load * b;
  }

  private flux(a: number, b: number, face: number, gravity: number) {
    const s = this.cells;
    const h = s[a + depth], other = s[b + depth];
    if (h + other < 0.0001) return 0;
    const drag = (s[a + resistance] + s[b + resistance]) * 0.5;
    const slope = h - other;
    const pressure = slope * (this.wet ? 0.16 + this.settings.bloom * 0.2 * Math.min(s[a + moisture], s[b + moisture]) : 0.055);
    const suction = this.wet ? 0.04 * (s[a + moisture] - s[b + moisture]) : 0;
    // A dry contact line resists motion. Once wetted, a channel carries more flow.
    const downstream = gravity < 0 ? a : b;
    const upstreamDepth = gravity < 0 ? other : h;
    const pinning = s[downstream + adhesion] / (1 + s[downstream + depth] * 2 + 5 * s[downstream + moisture]);
    const downhill = gravity * Math.max(0, upstreamDepth - pinning) ** 2 / (1 + upstreamDepth);
    const mobility = this.gravity && !this.wet ? Math.min(1, Math.max(h, other) ** 2) : 1;
    const flow = (s[a + face] * 0.54 + pressure * mobility + downhill + suction) / (1 + drag);
    return Math.max(-other, Math.min(h, flow));
  }

  private exchange(i: number, j: number, flow: number) {
    if (!flow) return;
    const from = flow > 0 ? i : j, to = flow > 0 ? j : i;
    const moved = Math.abs(flow) * this.scale[from];
    const fraction = moved / this.cells[from * fields + depth];
    for (let c = 0; c < 5; c++) {
      const value = c === depth ? moved : this.cells[from * fields + c] * fraction;
      this.delta[from * 5 + c] -= value;
      this.delta[to * 5 + c] += value;
    }
  }

  step(rotation = 0) {
    if (this.right <= this.left) return false;
    const w = this.width, s = this.cells;
    // Map screen-down into the current canvas axes.
    const angle = rotation * Math.PI / 180;
    const force = this.gravity ? 1.1 * this.settings.gravityStrength : 0;
    const gx = force * Math.sin(angle), gy = force * Math.cos(angle);
    const left = Math.max(0, this.left - 1), right = Math.min(w, this.right + 1);
    const top = Math.max(0, this.top - 1), bottom = Math.min(this.height, this.bottom + 1);
    // Limit total outflow before moving any pigment, independent of traversal order.
    for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) {
      const i = y * w + x, a = i * fields;
      s[a + east] = x + 1 < right ? this.flux(a, a + fields, east, gx) : 0;
      s[a + south] = y + 1 < bottom ? this.flux(a, a + w * fields, south, gy) : 0;
      const out = Math.max(0, s[a + east]) + Math.max(0, s[a + south])
        + (x > left ? Math.max(0, -s[a - fields + east]) : 0)
        + (y > top ? Math.max(0, -s[a - w * fields + south]) : 0);
      this.scale[i] = out ? Math.min(1, 0.92 * s[a + depth] / out) : 1;
    }
    for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) {
      const i = y * w + x;
      this.exchange(i, i + 1, s[i * fields + east]);
      this.exchange(i, i + w, s[i * fields + south]);
    }
    let moving = false;
    for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) {
      const i = y * w + x, a = i * fields;
      for (let c = 0; c < 5; c++) {
        s[a + c] += this.delta[i * 5 + c];
        this.delta[i * 5 + c] = 0;
      }
      const h = s[a + depth];
      if (h <= 0) continue;
      if (x === left) this.left = left;
      if (y === top) this.top = top;
      if (x === right - 1) this.right = right;
      if (y === bottom - 1) this.bottom = bottom;
      const base = this.underlying;
      if (this.wet && base && base[i * 4 + 3] && s[a + mass] > 0) {
        // Tint only the mobile pigment. Saturated fibers release less color on later passes.
        const pickup = this.settings.pickup * (base[i * 4 + 3] / 255) * Math.min(1, h * 2) * (1 - s[a + moisture]) * 0.08;
        for (let c = 0; c < 3; c++) {
          const channel = a + red + c;
          s[channel] += (base[i * 4 + c] * s[a + mass] - s[channel]) * pickup;
        }
      }
      const absorb = Math.min(h, (1 - s[a + moisture]) * (0.014 + 0.022 * s[a + resistance]));
      s[a + moisture] = Math.min(1, s[a + moisture] * 0.985 + absorb);
      s[a + depth] = Math.max(0, h - absorb - 0.012);
      const grain = this.wet ? this.settings.granulation * Math.max(0, s[a + resistance] - 0.45) : 0;
      const edge = this.wet && this.settings.edgeDarkening && (x === 0 || x === w - 1 || y === 0 || y === this.height - 1 ||
        !s[a - fields + depth] || !s[a + fields + depth] || !s[a - w * fields + depth] || !s[a + w * fields + depth]);
      const rim = edge ? this.settings.edgeDarkening * 0.45 : 0;
      const settle = s[a + depth] ? Math.min(1, 0.018 + absorb / h + grain + rim) : 1;
      const lift = this.wet ? 0.025 * Math.min(1, s[a + depth]) : 0;
      for (let c = 0; c < 4; c++) {
        const bound = s[a + c] * settle - s[a + dry + c] * lift;
        s[a + c] -= bound;
        s[a + dry + c] += bound;
      }
      if (s[a + depth] > 0) moving = true;
    }
    return moving;
  }

  pigment(x: number, y: number) {
    const i = (y * this.width + x) * fields;
    return this.cells[i + mass] + this.cells[i + dry];
  }

  render(data: Uint8ClampedArray, region: Region, aboveWeave = false) {
    const s = this.cells;
    for (let y = 0, p = 0; y < region.h; y++) for (let x = 0; x < region.w; x++, p += 4) {
      const a = ((region.y + y) * this.width + region.x + x) * fields;
      const total = s[a] + s[a + dry];
      if (!total) continue;
      for (let c = 1; c <= 3; c++) data[p + c - 1] = (s[a + c] + s[a + dry + c]) / total;
      // Only pigment above the weave fills the troughs between fibers.
      const density = aboveWeave ? Math.max(0, total - 0.65) : total;
      data[p + 3] = 255 * (1 - Math.exp(-1.6 * density));
    }
  }
}
