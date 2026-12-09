// Brushes that work on the pixels already there: smudge drags color along, blur softens. Both change a working copy
// of the layer (`work`) in round soft dabs along the stroke; the changed part is then put on the layer as one change.
import type { Selection } from "./selection";
import { makeCanvas, type Region } from "./raster";

export type RetouchKind = "smudge" | "blur";
type Point = { x: number; y: number; pressure: number };

export class RetouchStroke {
  dirty: Region | null = null;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly side: number;
  private readonly dab: HTMLCanvasElement;
  private readonly carry: HTMLCanvasElement;
  private readonly scratch: HTMLCanvasElement;
  private last: Point | null = null;
  private carried = false;

  constructor(readonly work: HTMLCanvasElement, readonly kind: RetouchKind, readonly size: number, readonly strength: number,
    readonly pressure: boolean, selection: Selection | null) {
    this.ctx = work.getContext("2d")!;
    if (selection) this.ctx.clip(selection.path);
    this.side = Math.max(2, Math.ceil(size));
    this.dab = makeCanvas(this.side, this.side);
    this.carry = makeCanvas(this.side, this.side);
    this.scratch = makeCanvas(this.side, this.side);
    const d = this.dab.getContext("2d")!;
    const r = this.side / 2;
    const g = d.createRadialGradient(r, r, 0, r, r, r);
    g.addColorStop(0, "rgba(0,0,0,1)");
    g.addColorStop(0.5, "rgba(0,0,0,0.8)");
    g.addColorStop(1, "rgba(0,0,0,0)");
    d.fillStyle = g;
    d.fillRect(0, 0, this.side, this.side);
  }

  add(p: Point) {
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

  private stamp(p: Point) {
    const x = Math.round(p.x - this.side / 2);
    const y = Math.round(p.y - this.side / 2);
    const amount = this.strength * (this.pressure ? p.pressure : 1);
    const s = this.scratch.getContext("2d")!;
    s.save();
    s.globalCompositeOperation = "copy";
    if (this.kind === "blur") {
      s.filter = `blur(${Math.max(0.5, this.side / 10)}px)`;
      s.drawImage(this.work, x, y, this.side, this.side, 0, 0, this.side, this.side);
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
    // A mix of old and new by the dab's alpha times the amount: the old part is cleared that much, then the new part
    // added ("lighter" adds premultiplied colors), so transparent areas can be smudged into too.
    this.ctx.save();
    this.ctx.globalAlpha = amount;
    this.ctx.globalCompositeOperation = "destination-out";
    this.ctx.drawImage(this.dab, x, y);
    this.ctx.globalCompositeOperation = "lighter";
    this.ctx.drawImage(this.scratch, x, y);
    this.ctx.restore();
    const r = { x, y, w: this.side, h: this.side };
    const d = this.dirty;
    this.dirty = !d ? r : {
      x: Math.min(d.x, r.x), y: Math.min(d.y, r.y),
      w: Math.max(d.x + d.w, r.x + r.w) - Math.min(d.x, r.x), h: Math.max(d.y + d.h, r.y + r.h) - Math.min(d.y, r.y),
    };
  }
}
