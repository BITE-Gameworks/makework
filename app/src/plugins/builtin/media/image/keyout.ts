// Removing a picture's background: by its color (a flat backdrop, as image models are often asked for), or by a
// cut-out model's mask. Both work on RGBA bytes in place.

export interface Pixels { data: Uint8ClampedArray; width: number; height: number }
export type Rgb = [number, number, number];

export interface KeyOptions {
  color: Rgb;
  // How far from the color a pixel may be and still go (0 to 100), and over how much more it fades out.
  tolerance: number;
  softness: number;
  // Only the backdrop reached from the edges goes, so the same color inside the subject stays.
  fromEdges: boolean;
  // Pixels only fade, with their colors as they were: the backdrop's share isn't taken out of them.
  keepColors?: boolean;
}

export const hexOf = ([r, g, b]: Rgb) => `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
export const rgbOfHex = (hex: string): Rgb => {
  const n = parseInt(hex.replace("#", "").slice(0, 6), 16) || 0;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

// The most common color along the edges (in steps of 8 per channel, then averaged): the backdrop, usually.
export function edgeColor({ data, width, height }: Pixels): Rgb {
  const counts = new Map<number, { n: number; r: number; g: number; b: number }>();
  const add = (x: number, y: number) => {
    const i = (y * width + x) * 4;
    if (data[i + 3]! < 128) return;
    const key = ((data[i]! >> 3) << 10) | ((data[i + 1]! >> 3) << 5) | (data[i + 2]! >> 3);
    const c = counts.get(key) ?? { n: 0, r: 0, g: 0, b: 0 };
    c.n++;
    c.r += data[i]!;
    c.g += data[i + 1]!;
    c.b += data[i + 2]!;
    counts.set(key, c);
  };
  for (let x = 0; x < width; x++) {
    add(x, 0);
    add(x, height - 1);
  }
  for (let y = 1; y < height - 1; y++) {
    add(0, y);
    add(width - 1, y);
  }
  let best: { n: number; r: number; g: number; b: number } | null = null;
  for (const c of counts.values()) if (!best || c.n > best.n) best = c;
  return best ? [Math.round(best.r / best.n), Math.round(best.g / best.n), Math.round(best.b / best.n)] : [255, 255, 255];
}

// Distance between colors, 0 to about 100, weighted for how eyes see them.
export function colorDistance(data: Uint8ClampedArray, i: number, [r, g, b]: Rgb): number {
  const dr = data[i]! - r;
  const dg = data[i + 1]! - g;
  const db = data[i + 2]! - b;
  const mean = (data[i]! + r) / 2;
  return Math.sqrt((2 + mean / 256) * dr * dr + 4 * dg * dg + (2 + (255 - mean) / 256) * db * db) / 7.65;
}

// Takes the backdrop color out. Edge pixels, a mix of subject and backdrop, become partly clear with the backdrop's
// share taken out of their color, so no fringe of it stays.
export function keyOut(pixels: Pixels, options: KeyOptions): void {
  const { data, width, height } = pixels;
  const area = width * height;
  const low = Math.max(0, options.tolerance);
  const high = low + Math.max(0.5, options.softness);
  // How much of each pixel is backdrop: 1 is all of it.
  const share = new Float32Array(area);
  for (let p = 0; p < area; p++) {
    const d = colorDistance(data, p * 4, options.color);
    share[p] = d <= low ? 1 : d >= high ? 0 : (high - d) / (high - low);
  }
  if (options.fromEdges) {
    const reached = new Uint8Array(area);
    const stack: number[] = [];
    const visit = (p: number) => {
      if (!reached[p] && share[p]! > 0) {
        reached[p] = 1;
        stack.push(p);
      }
    };
    for (let x = 0; x < width; x++) {
      visit(x);
      visit((height - 1) * width + x);
    }
    for (let y = 0; y < height; y++) {
      visit(y * width);
      visit(y * width + width - 1);
    }
    while (stack.length) {
      const p = stack.pop()!;
      // Only through pixels that are mostly backdrop, so a soft edge doesn't lead inside the subject.
      if (share[p]! < 0.5) continue;
      const x = p % width;
      if (x > 0) visit(p - 1);
      if (x < width - 1) visit(p + 1);
      if (p >= width) visit(p - width);
      if (p < area - width) visit(p + width);
    }
    for (let p = 0; p < area; p++) if (!reached[p]) share[p] = 0;
  }
  const [kr, kg, kb] = options.color;
  for (let p = 0; p < area; p++) {
    const s = share[p]!;
    if (s === 0) continue;
    const i = p * 4;
    const keep = 1 - s;
    if (keep <= 0.004) {
      data[i + 3] = 0;
      continue;
    }
    if (!options.keepColors) {
      data[i] = (data[i]! - s * kr) / keep;
      data[i + 1] = (data[i + 1]! - s * kg) / keep;
      data[i + 2] = (data[i + 2]! - s * kb) / keep;
    }
    data[i + 3] = data[i + 3]! * keep;
  }
}

// Keeps what a cut-out model's mask (0 to 255 a pixel, the picture's size) says is the subject.
export function applyMask(pixels: Pixels, mask: Uint8ClampedArray | Uint8Array, stride = 1): void {
  const { data } = pixels;
  for (let p = 0, i = 3; i < data.length; p++, i += 4) data[i] = Math.round((data[i]! * mask[p * stride + (stride - 1)]!) / 255);
}

export interface EdgeOptions {
  // Pixels the subject's edge moves out (positive) or in (negative), to take back or cut off a leftover rim.
  grow: number;
  // Pixels the edge fades over.
  feather: number;
}

// Moves and softens the edge of what is left. Grown pixels take the color of the subject next to them.
export function adjustEdge(pixels: Pixels, options: EdgeOptions): void {
  const { data, width, height } = pixels;
  const area = width * height;
  const radius = Math.min(50, Math.round(Math.abs(options.grow)));
  if (radius > 0) {
    const grow = options.grow > 0;
    let alpha = new Uint8ClampedArray(area);
    // Where each pixel's alpha came from, so a grown pixel can take that pixel's color.
    let from = new Int32Array(area);
    for (let p = 0; p < area; p++) {
      alpha[p] = data[p * 4 + 3]!;
      from[p] = p;
    }
    const pass = (step: number, length: number, lines: number, lineStep: number) => {
      const nextAlpha = new Uint8ClampedArray(area);
      const nextFrom = new Int32Array(area);
      for (let line = 0; line < lines; line++) {
        const start = line * lineStep;
        for (let i = 0; i < length; i++) {
          const p = start + i * step;
          let best = alpha[p]!;
          let bestFrom = from[p]!;
          for (let d = Math.max(0, i - radius); d <= Math.min(length - 1, i + radius); d++) {
            const q = start + d * step;
            if (grow ? alpha[q]! > best : alpha[q]! < best) {
              best = alpha[q]!;
              bestFrom = from[q]!;
            }
          }
          nextAlpha[p] = best;
          nextFrom[p] = bestFrom;
        }
      }
      alpha = nextAlpha;
      from = nextFrom;
    };
    pass(1, width, height, width);
    pass(width, height, width, 1);
    for (let p = 0; p < area; p++) {
      const i = p * 4;
      if (grow && alpha[p]! > data[i + 3]!) {
        const j = from[p]! * 4;
        data[i] = data[j]!;
        data[i + 1] = data[j + 1]!;
        data[i + 2] = data[j + 2]!;
      }
      data[i + 3] = alpha[p]!;
    }
  }
  const feather = Math.min(50, Math.round(options.feather));
  if (feather > 0) {
    // Two box blurs of the alpha, across then down, close to a Gaussian.
    let alpha = new Float32Array(area);
    for (let p = 0; p < area; p++) alpha[p] = data[p * 4 + 3]!;
    const blur = (step: number, length: number, lines: number, lineStep: number) => {
      const out = new Float32Array(area);
      for (let line = 0; line < lines; line++) {
        const start = line * lineStep;
        let sum = 0;
        let count = 0;
        for (let i = 0; i < Math.min(length, feather); i++) {
          sum += alpha[start + i * step]!;
          count++;
        }
        for (let i = 0; i < length; i++) {
          const add = i + feather;
          if (add < length) {
            sum += alpha[start + add * step]!;
            count++;
          }
          const drop = i - feather - 1;
          if (drop >= 0) {
            sum -= alpha[start + drop * step]!;
            count--;
          }
          out[start + i * step] = sum / count;
        }
      }
      alpha = out;
    };
    for (let round = 0; round < 2; round++) {
      blur(1, width, height, width);
      blur(width, height, width, 1);
    }
    // Only the edge fades: a pixel never becomes more opaque than it was.
    for (let p = 0; p < area; p++) data[p * 4 + 3] = Math.min(data[p * 4 + 3]!, Math.round(alpha[p]!));
  }
}
