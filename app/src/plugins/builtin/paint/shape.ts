// Finding a picture's subject without AI: the backdrop's color is worked out from the edges (even when it fades from one
// shade to another), connected areas of it go, and what is left becomes a distance field: how far each pixel is inside
// the outline. A distance field smooths, grows and shrinks cleanly, and its edge stays soft at any size.
import { colorDistance, edgeColor, type Pixels } from "../media/image/keyout";

export interface ShapeOptions {
  // How far from the backdrop a color may be and still go (0 to 100).
  tolerance: number;
  // Pixels the outline is smoothed over.
  smooth: number;
  // Pixels the outline moves out (positive) or in (negative).
  grow: number;
  // Pixels the edge fades over, beyond the usual one.
  feather: number;
  // Backdrop showing through the subject (between an arm and the body) goes too.
  holes: boolean;
  // A hard edge and the colors as they are, for pixel art.
  hard?: boolean;
}

const clearAlpha = 128;
// Areas smaller than this share of the largest are specks: left-over bits outside, pinholes inside.
const speckShare = 0.002;

// The backdrop's color at each place, as a curve through the colors along the edges.
export function backdropOf(p: Pixels): (x: number, y: number) => [number, number, number] {
  const { data, width, height } = p;
  const start = edgeColor(p);
  const border: number[] = [];
  for (let x = 0; x < width; x++) border.push(x, (height - 1) * width + x);
  for (let y = 1; y < height - 1; y++) border.push(y * width, y * width + width - 1);
  const basis = (i: number) => {
    const x = (2 * (i % width)) / Math.max(1, width - 1) - 1;
    const y = (2 * Math.floor(i / width)) / Math.max(1, height - 1) - 1;
    return [1, x, y, x * x, y * y, x * y];
  };
  let fit = [0, 1, 2].map((c) => [start[c]!, 0, 0, 0, 0, 0]);
  const at = (b: number[]) => fit.map((f) => f.reduce((sum, v, k) => sum + v * b[k]!, 0)) as [number, number, number];
  for (const reach of [22, 12, 8]) {
    const used = border.filter((i) => data[i * 4 + 3]! >= clearAlpha && colorDistance(data, i * 4, at(basis(i))) <= reach);
    if (used.length < Math.max(12, border.length * 0.15)) break;
    const rows = used.map(basis);
    fit = [0, 1, 2].map((c) => leastSquares(rows, used.map((i) => data[i * 4 + c]!)));
  }
  return (x, y) => at(basis(y * width + x));
}

function leastSquares(rows: number[][], values: number[]): number[] {
  const n = rows[0]!.length;
  const m = Array.from({ length: n }, (_, r) => Array.from({ length: n + 1 }, (_, c) => (r === c && r ? 1e-3 * rows.length : 0)));
  rows.forEach((row, k) => {
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) m[r]![c]! += row[r]! * row[c]!;
      m[r]![n]! += row[r]! * values[k]!;
    }
  });
  for (let i = 0; i < n; i++) {
    let pivot = i;
    for (let r = i + 1; r < n; r++) if (Math.abs(m[r]![i]!) > Math.abs(m[pivot]![i]!)) pivot = r;
    [m[i], m[pivot]] = [m[pivot]!, m[i]!];
    const lead = m[i]![i]! || 1e-9;
    for (let r = 0; r < n; r++) {
      if (r === i) continue;
      const by = m[r]![i]! / lead;
      for (let c = i; c <= n; c++) m[r]![c]! -= by * m[i]![c]!;
    }
  }
  return m.map((row, i) => row[n]! / (row[i]! || 1e-9));
}

// The connected areas of `mask`'s ones: each pixel's area (-1 outside), and each area's size and whether it meets the
// picture's border. `corners`: touching at a corner counts.
export function areasOf(mask: Uint8Array, width: number, height: number, corners: boolean) {
  const labels = new Int32Array(mask.length).fill(-1);
  const sizes: number[] = [];
  const border: boolean[] = [];
  const stack: number[] = [];
  for (let first = 0; first < mask.length; first++) {
    if (!mask[first] || labels[first] !== -1) continue;
    const label = sizes.length;
    sizes.push(0);
    border.push(false);
    labels[first] = label;
    stack.push(first);
    while (stack.length) {
      const i = stack.pop()!;
      const x = i % width;
      const y = (i - x) / width;
      sizes[label]!++;
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) border[label] = true;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          if ((!dx && !dy) || (!corners && dx && dy)) continue;
          const [nx, ny] = [x + dx, y + dy];
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          const j = ny * width + nx;
          if (!mask[j] || labels[j] !== -1) continue;
          labels[j] = label;
          stack.push(j);
        }
    }
  }
  return { labels, sizes, border };
}

// The distance from each pixel to the nearest one of `mask`'s ones (Felzenszwalb and Huttenlocher, exact).
export function distanceTo(mask: Uint8Array, width: number, height: number): Float32Array {
  const far = 1e10;
  const out = new Float32Array(mask.length);
  for (let i = 0; i < mask.length; i++) out[i] = mask[i] ? 0 : far;
  const longest = Math.max(width, height);
  const line = new Float64Array(longest);
  const at = new Int32Array(longest);
  const edges = new Float64Array(longest + 1);
  const pass = (start: number, step: number, n: number) => {
    for (let i = 0; i < n; i++) line[i] = out[start + i * step]!;
    let k = 0;
    at[0] = 0;
    edges[0] = -Infinity;
    edges[1] = Infinity;
    for (let q = 1; q < n; q++) {
      const meet = () => (line[q]! + q * q - (line[at[k]!]! + at[k]! * at[k]!)) / (2 * q - 2 * at[k]!);
      let s = meet();
      while (s <= edges[k]!) {
        k--;
        s = meet();
      }
      k++;
      at[k] = q;
      edges[k] = s;
      edges[k + 1] = Infinity;
    }
    k = 0;
    for (let q = 0; q < n; q++) {
      while (edges[k + 1]! < q) k++;
      out[start + q * step] = (q - at[k]!) ** 2 + line[at[k]!]!;
    }
  };
  for (let x = 0; x < width; x++) pass(x, width, height);
  for (let y = 0; y < height; y++) pass(y * width, 1, width);
  for (let i = 0; i < out.length; i++) out[i] = Math.sqrt(out[i]!);
  return out;
}

function blur(field: Float32Array, width: number, height: number, radius: number): Float32Array {
  let from = field;
  const line = (start: number, step: number, n: number, to: Float32Array) => {
    let sum = 0;
    const value = (i: number) => from[start + Math.min(n - 1, Math.max(0, i)) * step]!;
    for (let i = -radius; i <= radius; i++) sum += value(i);
    for (let i = 0; i < n; i++) {
      to[start + i * step] = sum / (2 * radius + 1);
      sum += value(i + radius + 1) - value(i - radius);
    }
  };
  for (let round = 0; round < 2; round++) {
    const across = new Float32Array(field.length);
    for (let y = 0; y < height; y++) line(y * width, 1, width, across);
    from = across;
    const down = new Float32Array(field.length);
    for (let x = 0; x < width; x++) line(x, width, height, down);
    from = down;
  }
  return from;
}

// How far inside the subject's outline each pixel is, in pixels (negative outside).
export function subjectField(p: Pixels, options: Pick<ShapeOptions, "tolerance" | "smooth" | "holes">): Float32Array {
  const { data, width, height } = p;
  const backdrop = backdropOf(p);
  const like = new Uint8Array(width * height);
  for (let y = 0, i = 0; y < height; y++)
    for (let x = 0; x < width; x++, i++)
      like[i] = data[i * 4 + 3]! < clearAlpha || colorDistance(data, i * 4, backdrop(x, y)) <= options.tolerance ? 1 : 0;
  const open = areasOf(like, width, height, false);
  const hole = Math.max(4, width * height * speckShare * 0.1);
  const subject = new Uint8Array(width * height);
  for (let i = 0; i < subject.length; i++) {
    const area = open.labels[i]!;
    subject[i] = area >= 0 && (open.border[area] || (options.holes && open.sizes[area]! >= hole)) ? 0 : 1;
  }
  const kept = areasOf(subject, width, height, true);
  const least = kept.sizes.reduce((a, b) => Math.max(a, b), 0) * speckShare;
  const cleared = new Uint8Array(width * height);
  for (let i = 0; i < subject.length; i++) {
    if (subject[i] && kept.sizes[kept.labels[i]!]! < least) subject[i] = 0;
    cleared[i] = subject[i] ? 0 : 1;
  }
  const inside = distanceTo(cleared, width, height);
  const outside = distanceTo(subject, width, height);
  // Far from the outline the distance doesn't matter, and a huge one (nothing on that side) would spoil the blur.
  const limit = 64;
  const field = new Float32Array(width * height);
  for (let i = 0; i < field.length; i++) field[i] = subject[i] ? Math.min(limit, inside[i]! - 0.5) : -Math.min(limit, outside[i]! - 0.5);
  const radius = Math.round(options.smooth);
  return radius > 0 ? blur(field, width, height, radius) : field;
}

// Keeps what is inside the outline of `field` (made from the picture `scale` times as large, 1 or less). Pixels at the
// edge mix subject and backdrop, so they take the color of the subject just inside; so do grown ones.
export function cutByField(p: Pixels, field: Float32Array, fw: number, fh: number, scale: number, options: Pick<ShapeOptions, "grow" | "feather" | "hard">): void {
  const { data, width, height } = p;
  const original = new Uint8ClampedArray(data);
  const sample = (x: number, y: number) => {
    const u = Math.min(fw - 1, Math.max(0, (x + 0.5) * scale - 0.5));
    const v = Math.min(fh - 1, Math.max(0, (y + 0.5) * scale - 0.5));
    const [x0, y0] = [Math.floor(u), Math.floor(v)];
    const [x1, y1] = [Math.min(fw - 1, x0 + 1), Math.min(fh - 1, y0 + 1)];
    const [a, b] = [u - x0, v - y0];
    return ((field[y0 * fw + x0]! * (1 - a) + field[y0 * fw + x1]! * a) * (1 - b) + (field[y1 * fw + x0]! * (1 - a) + field[y1 * fw + x1]! * a) * b) / scale;
  };
  // How far inside a color is the subject's alone.
  const pure = 1.5 / Math.min(1, scale);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const d = sample(x, y);
      const edge = d + options.grow;
      const cover = options.hard ? (edge > 0 ? 1 : 0) : Math.min(1, Math.max(0, 0.5 + edge / (1 + options.feather)));
      if (cover === 0) {
        data[i + 3] = 0;
        continue;
      }
      let from = i;
      if (d < pure && (!options.hard || d <= 0)) {
        let [px, py] = [x, y];
        for (let step = 0, at = d; step < 3 && at < pure; step++) {
          const gx = sample(px + 1, py) - sample(px - 1, py);
          const gy = sample(px, py + 1) - sample(px, py - 1);
          const length = Math.hypot(gx, gy);
          if (length < 1e-3) break;
          px = Math.min(width - 1, Math.max(0, px + (gx / length) * (pure - at)));
          py = Math.min(height - 1, Math.max(0, py + (gy / length) * (pure - at)));
          at = sample(px, py);
        }
        const j = (Math.round(py) * width + Math.round(px)) * 4;
        if (original[j + 3]! >= clearAlpha) from = j;
      }
      data[i] = original[from]!;
      data[i + 1] = original[from + 1]!;
      data[i + 2] = original[from + 2]!;
      data[i + 3] = Math.round(original[from + 3]! * cover);
    }
}
