// Brushes that work on the pixels already there: smudge drags color along, blur softens, clone and heal paint with
// pixels from elsewhere (heal then matches their color to the surroundings). All change a working copy of the layer
// (`work`) in round soft dabs along the stroke; the changed part is then put on the layer as one change.
import { pixelCells } from "./brushes";
import { healed } from "./heal";
import { clampRegion, makeCanvas, type Region } from "./raster";

export type RetouchKind = "smudge" | "blur" | "clone" | "heal";
// Where clone and heal take their pixels: this picture, at this distance from where they are painted.
export interface CloneSource { pixels: HTMLCanvasElement; dx: number; dy: number }
export type BrushPoint = { x: number; y: number; pressure: number };

// Puts dabs of a round brush along a stroke, close enough together to look like one.
export class Dabs {
  private last: BrushPoint | null = null;
  constructor(private readonly side: number, private readonly stamp: (p: BrushPoint) => void) {}

  add(p: BrushPoint) {
    if (!this.last) {
      this.last = p;
      return this.stamp(p);
    }
    const spacing = Math.max(1, this.side * 0.15);
    const dist = Math.hypot(p.x - this.last.x, p.y - this.last.y);
    for (let t = spacing; t <= dist; t += spacing) {
      const k = t / dist;
      this.stamp({ x: this.last.x + (p.x - this.last.x) * k, y: this.last.y + (p.y - this.last.y) * k, pressure: this.last.pressure + (p.pressure - this.last.pressure) * k });
    }
    if (dist >= spacing) this.last = p;
  }
}

export const joined = (a: Region | null, b: Region): Region => !a ? b : {
  x: Math.min(a.x, b.x), y: Math.min(a.y, b.y),
  w: Math.max(a.x + a.w, b.x + b.w) - Math.min(a.x, b.x), h: Math.max(a.y + a.h, b.y + b.h) - Math.min(a.y, b.y),
};

// A square of a picture, wide enough that a blur of its middle has real pixels all around. Past the picture's edges the
// last pixels go on, or the edges would fade. `onto`: a canvas of that size to use again.
export function extended(picture: HTMLCanvasElement, x: number, y: number, side: number, onto = makeCanvas(side, side)): HTMLCanvasElement {
  const { width: w, height: h } = picture;
  const c = onto.getContext("2d")!;
  c.clearRect(0, 0, side, side);
  c.imageSmoothingEnabled = false;
  const parts = (from: number, size: number) => [
    { at: from, length: Math.min(side, -from), source: 0, take: 1 },
    { at: Math.max(0, from), length: Math.min(from + side, size) - Math.max(0, from), source: Math.max(0, from), take: 0 },
    { at: Math.max(size, from), length: from + side - Math.max(size, from), source: size - 1, take: 1 },
  ].filter((p) => p.length > 0);
  for (const px of parts(x, w)) for (const py of parts(y, h))
    c.drawImage(picture, px.source, py.source, px.take || px.length, py.take || py.length, px.at - x, py.at - y, px.length, py.length);
  return onto;
}

export class RetouchStroke {
  dirty: Region | null = null;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly side: number;
  private readonly dab: HTMLCanvasElement;
  private readonly carry: HTMLCanvasElement;
  private readonly scratch: HTMLCanvasElement;
  private readonly dabs: Dabs;
  private carried = false;
  private wide: HTMLCanvasElement | null = null;
  private readonly painted: HTMLCanvasElement | null;

  constructor(readonly work: HTMLCanvasElement, readonly kind: RetouchKind, readonly size: number, readonly strength: number,
    readonly pressure: boolean, private readonly source: CloneSource | null = null, hard = false) {
    this.ctx = work.getContext("2d")!;
    this.side = Math.max(hard ? 1 : 2, Math.ceil(size));
    this.dabs = new Dabs(this.side, (p) => this.stamp(p));
    this.dab = makeCanvas(this.side, this.side);
    this.carry = makeCanvas(this.side, this.side);
    this.scratch = makeCanvas(this.side, this.side);
    const d = this.dab.getContext("2d")!;
    this.painted = kind === "heal" ? makeCanvas(work.width, work.height) : null;
    if (hard) {
      for (const [x, y] of pixelCells(this.side, true)) d.fillRect(x, y, 1, 1);
      return;
    }
    const r = this.side / 2;
    const g = d.createRadialGradient(r, r, 0, r, r, r);
    g.addColorStop(0, "rgba(0,0,0,1)");
    // Copied pixels are whole up to near the edge.
    if (source) g.addColorStop(0.7, "rgba(0,0,0,1)");
    else g.addColorStop(0.5, "rgba(0,0,0,0.8)");
    g.addColorStop(1, "rgba(0,0,0,0)");
    d.fillStyle = g;
    d.fillRect(0, 0, this.side, this.side);
  }

  add(p: BrushPoint) {
    this.dabs.add(p);
  }

  private stamp(p: BrushPoint) {
    const x = Math.round(p.x - this.side / 2);
    const y = Math.round(p.y - this.side / 2);
    const amount = this.strength * (this.pressure ? p.pressure : 1);
    const s = this.scratch.getContext("2d")!;
    s.save();
    s.globalCompositeOperation = "copy";
    if (this.kind === "blur") {
      const radius = Math.max(0.5, this.side / 10);
      const margin = Math.ceil(radius * 3);
      s.filter = `blur(${radius}px)`;
      this.wide = extended(this.work, x - margin, y - margin, this.side + margin * 2, this.wide ?? undefined);
      s.drawImage(this.wide, -margin, -margin);
    } else if (this.source) {
      s.drawImage(this.source.pixels, x + this.source.dx, y + this.source.dy, this.side, this.side, 0, 0, this.side, this.side);
    } else {
      if (!this.carried) {
        this.carry.getContext("2d")!.drawImage(this.work, x, y, this.side, this.side, 0, 0, this.side, this.side);
        this.carried = true;
      }
      s.drawImage(this.carry, 0, 0);
    }
    s.filter = "none";
    s.globalCompositeOperation = "destination-in";
    s.drawImage(this.dab, 0, 0);
    s.restore();
    if (this.kind === "smudge") {
      // The color carried along takes on some of what it passes over.
      const c = this.carry.getContext("2d")!;
      c.save();
      c.globalAlpha = 1 - amount;
      c.drawImage(this.work, x, y, this.side, this.side, 0, 0, this.side, this.side);
      c.restore();
    }
    if (this.source) {
      // Over what is there: where the source is empty, nothing is copied.
      this.ctx.save();
      this.ctx.globalAlpha = amount;
      this.ctx.drawImage(this.scratch, x, y);
      this.ctx.restore();
    } else this.mix(x, y, amount);
    if (this.painted) {
      const mask = this.painted.getContext("2d")!;
      mask.globalAlpha = amount;
      mask.drawImage(this.dab, x, y);
    }
    this.dirty = joined(this.dirty, { x, y, w: this.side, h: this.side });
  }

  private mix(x: number, y: number, amount: number) {
    // A mix of old and new by the dab's alpha times the amount: the old part is cleared that much, then the new part
    // added ("lighter" adds premultiplied colors), so transparent areas can be smudged into too.
    this.ctx.save();
    this.ctx.globalAlpha = amount;
    this.ctx.globalCompositeOperation = "destination-out";
    this.ctx.drawImage(this.dab, x, y);
    this.ctx.globalCompositeOperation = "lighter";
    this.ctx.drawImage(this.scratch, x, y);
    this.ctx.restore();
  }

  // Ends a healing stroke: what was copied gets the colors around the painted part. `layer`: as it was before.
  finish(layer: HTMLCanvasElement) {
    const r = this.dirty && clampRegion({ x: this.dirty.x - 3, y: this.dirty.y - 3, w: this.dirty.w + 6, h: this.dirty.h + 6 }, this.work.width, this.work.height);
    if (!r || !this.painted || !this.source) return;
    const pixels = (c: HTMLCanvasElement) => c.getContext("2d")!.getImageData(r.x, r.y, r.w, r.h).data;
    const copy = makeCanvas(this.work.width, this.work.height);
    copy.getContext("2d")!.drawImage(this.source.pixels, -this.source.dx, -this.source.dy);
    const amount = pixels(this.painted);
    const out = healed(pixels(layer), pixels(copy), Uint8Array.from({ length: r.w * r.h }, (_, i) => amount[i * 4 + 3]!), r.w, r.h);
    this.ctx.putImageData(new ImageData(out, r.w, r.h), r.x, r.y);
    this.dirty = r;
  }
}
