// Finding what belongs together in a picture without AI: every pixel goes to the seed it reaches most cheaply, where
// crossing a change of color costs much more than distance. So a region follows an object's own colors up to its edge.
import type { Segmenter } from "../../../core/ai/segment";
import { clickMaskSide } from "../../../core/segment";

// How much a full change of color costs, in pixels of plain distance.
const colorWeight = 400;

// Labels a w x h RGBA picture from `seeds` (label per pixel, -1 for none): each pixel's cheapest seed and its cost.
// With `opaqueOnly`, clear pixels stay -1 and can't be crossed.
export function regionsFrom(rgba: ArrayLike<number>, w: number, h: number, seeds: Int16Array, opaqueOnly = false): { labels: Int16Array; cost: Float32Array } {
  const labels = new Int16Array(w * h).fill(-1);
  const cost = new Float32Array(w * h).fill(Infinity);
  const heap = new MinHeap();
  const open = (i: number) => !opaqueOnly || rgba[i * 4 + 3]! > 24;
  seeds.forEach((label, i) => {
    if (label < 0 || !open(i)) return;
    labels[i] = label;
    cost[i] = 0;
    heap.push(0, i);
  });
  const step = (a: number, b: number) => {
    const [i, j] = [a * 4, b * 4];
    const alpha = rgba[i + 3]! - rgba[j + 3]!;
    return (Math.abs(rgba[i]! - rgba[j]!) + Math.abs(rgba[i + 1]! - rgba[j + 1]!) + Math.abs(rgba[i + 2]! - rgba[j + 2]!) + 3 * Math.abs(alpha)) / 765;
  };
  for (let top = heap.pop(); top; top = heap.pop()) {
    const [at, i] = top;
    if (at > cost[i]!) continue;
    const x = i % w;
    const visit = (j: number) => {
      if (!open(j)) return;
      const next = at + 1 + colorWeight * step(i, j);
      if (next >= cost[j]!) return;
      cost[j] = next;
      labels[j] = labels[i]!;
      heap.push(next, j);
    };
    if (x > 0) visit(i - 1);
    if (x < w - 1) visit(i + 1);
    if (i >= w) visit(i - w);
    if (i < w * (h - 1)) visit(i + w);
  }
  return { labels, cost };
}

class MinHeap {
  private readonly keys: number[] = [];
  private readonly values: number[] = [];

  push(key: number, value: number) {
    let i = this.keys.length;
    this.keys.push(key);
    this.values.push(value);
    while (i > 0) {
      const up = (i - 1) >> 1;
      if (this.keys[up]! <= key) break;
      this.keys[i] = this.keys[up]!;
      this.values[i] = this.values[up]!;
      i = up;
    }
    this.keys[i] = key;
    this.values[i] = value;
  }

  pop(): [number, number] | null {
    if (!this.keys.length) return null;
    const out: [number, number] = [this.keys[0]!, this.values[0]!];
    const key = this.keys.pop()!;
    const value = this.values.pop()!;
    const size = this.keys.length;
    if (size) {
      let i = 0;
      for (;;) {
        let down = 2 * i + 1;
        if (down >= size) break;
        if (down + 1 < size && this.keys[down + 1]! < this.keys[down]!) down++;
        if (this.keys[down]! >= key) break;
        this.keys[i] = this.keys[down]!;
        this.values[i] = this.values[down]!;
        i = down;
      }
      this.keys[i] = key;
      this.values[i] = value;
    }
    return out;
  }
}

// Objects from clicks or a box without Segment Anything: what the points reach before the picture's border (or what is
// outside the box) does. Takes and gives what Segment Anything does, so either can be used.
export function regionSegmenter(): Segmenter {
  const side = clickMaskSide;
  let picture = new Uint8ClampedArray(side * side * 4);
  return {
    where: "device",
    look: async (rgba) => {
      const full = Math.round(Math.sqrt(rgba.length / 4));
      const each = full / side;
      picture = new Uint8ClampedArray(side * side * 4);
      for (let y = 0; y < side; y++)
        for (let x = 0; x < side; x++)
          for (let c = 0; c < 4; c++) {
            let sum = 0;
            for (let dy = 0; dy < each; dy++) for (let dx = 0; dx < each; dx++) sum += rgba[((y * each + dy) * full + x * each + dx) * 4 + c]!;
            picture[(y * side + x) * 4 + c] = sum / (each * each);
          }
      return "picture";
    },
    mask: async (_, prompt) => {
      const scale = side / 1024;
      const cell = (v: number) => Math.min(side - 1, Math.max(0, Math.floor(v * scale)));
      const seeds = new Int16Array(side * side).fill(-1);
      const box = prompt.box ?? { x0: 0, y0: 0, x1: 1023, y1: 1023 };
      const [x0, y0, x1, y1] = [cell(box.x0), cell(box.y0), cell(box.x1), cell(box.y1)];
      for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) if (x <= x0 || y <= y0 || x >= x1 || y >= y1) seeds[y * side + x] = 0;
      const points = prompt.points ?? [];
      const put = (x: number, y: number, label: number) => {
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const [px, py] = [x + dx, y + dy];
          if (px >= 0 && py >= 0 && px < side && py < side) seeds[py * side + px] = label;
        }
      };
      if (prompt.box && !points.some((p) => p.include)) put(Math.round((x0 + x1) / 2), Math.round((y0 + y1) / 2), 1);
      for (const p of points) put(cell(p.x), cell(p.y), p.include ? 1 : 0);
      const { labels } = regionsFrom(picture, side, side, seeds);
      return Uint8Array.from(labels, (l) => (l === 1 ? 255 : 0));
    },
  };
}
