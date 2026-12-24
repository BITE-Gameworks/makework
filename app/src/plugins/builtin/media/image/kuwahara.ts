import type { ImageEffect, EffectValues } from "../../../types";

const sectors = 8;
const directions = 32;
const elongations = 8;

// Kyprianidis et al., Anisotropic Kuwahara Filtering with Polynomial Weighting Functions (2010).
function kernel(width: number, radius: number, direction: number, anisotropy: number) {
  const angle = direction * Math.PI / directions;
  const cos = Math.cos(angle), sin = Math.sin(angle);
  const stretch = 1 + anisotropy / elongations;
  const major = radius * stretch, minor = radius / stretch;
  const limit = Math.ceil(major);
  const zeta = 2 / radius;
  const crossing = 3 * Math.PI / 16;
  const eta = (zeta + Math.cos(crossing)) / Math.sin(crossing) ** 2;
  const taps: { dx: number; dy: number; offset: number; weights: number[] }[] = [];
  for (let dy = -limit; dy <= limit; dy++) for (let dx = -limit; dx <= limit; dx++) {
    const u = (dx * cos + dy * sin) / major;
    const v = (dy * cos - dx * sin) / minor;
    const d = u * u + v * v;
    if (d > 1.000001) continue;
    const weights: number[] = [];
    let total = 0;
    for (let k = 0; k < sectors; k++) {
      const a = k * 2 * Math.PI / sectors;
      const x = u * Math.cos(a) + v * Math.sin(a);
      const y = v * Math.cos(a) - u * Math.sin(a);
      const weight = Math.max(0, x + zeta - eta * y * y) ** 2;
      total += weight;
      if (weight) weights.push(5 * k, weight);
    }
    for (let j = 1; j < weights.length; j += 2) weights[j] *= Math.exp(-3.125 * d) / total;
    taps.push({ dx, dy, offset: 4 * (dy * width + dx), weights });
  }
  return taps;
}

function structure(src: Uint8ClampedArray, width: number, height: number) {
  const tensor = new Float32Array(width * height * 3);
  for (let y = 0, i = 0; y < height; y++) for (let x = 0; x < width; x++, i++) {
    const p = i * 4;
    const left = x ? p - 4 : p, right = x + 1 < width ? p + 4 : p;
    const top = y ? p - width * 4 : p, bottom = y + 1 < height ? p + width * 4 : p;
    for (let c = 0; c < 3; c++) {
      const dx = src[right + c] * src[right + 3] - src[left + c] * src[left + 3];
      const dy = src[bottom + c] * src[bottom + 3] - src[top + c] * src[top + 3];
      tensor[i * 3] += dx * dx;
      tensor[i * 3 + 1] += dx * dy;
      tensor[i * 3 + 2] += dy * dy;
    }
  }
  const temp = new Float32Array(tensor.length);
  for (const horizontal of [true, false]) {
    const from = horizontal ? tensor : temp, to = horizontal ? temp : tensor;
    const stride = horizontal ? 3 : width * 3;
    const size = horizontal ? width : height;
    for (let i = 0; i < from.length; i++) {
      const pos = Math.floor(i / stride) % size;
      to[i] = (from[i - Math.min(2, pos) * stride] + 4 * from[pos ? i - stride : i] + 6 * from[i]
        + 4 * from[pos + 1 < size ? i + stride : i] + from[i + Math.min(2, size - 1 - pos) * stride]) / 16;
    }
  }
  return tensor;
}

export const filterRadius = (amount: number, values?: EffectValues) => Number(values?.radius ?? 2 + Math.round(amount * 6));

export function* filter({ width, height, data }: ImageData, amount: number, values?: EffectValues) {
  const src = data.slice();
  const tensor = structure(src, width, height);
  const stats = new Float64Array(sectors * 5);
  const kernels = new Map<number, ReturnType<typeof kernel>>();
  const radius = filterRadius(amount, values);
  const blend = Number(values?.blend ?? 100) / 100;
  const sharpness = Number(values?.sharpness ?? 20) ** 2;
  const anisotropy = Number(values?.anisotropy ?? 100) / 100;
  let start = performance.now();
  for (let y = 0, i = 0; y < height; y++) for (let x = 0; x < width; x++, i++) {
    if (x === 0 && performance.now() - start >= 12) {
      yield y / height;
      start = performance.now();
    }
    const p = 4 * i;
    if (!src[p + 3]) continue;
    const xx = tensor[3 * i], xy = tensor[3 * i + 1], yy = tensor[3 * i + 2];
    // The minor eigenvector follows the edge. Nearby orientations share the same ellipse.
    const level = xx + yy ? Math.round(anisotropy * elongations * Math.sqrt((xx - yy) ** 2 + 4 * xy * xy) / (xx + yy)) : 0;
    const direction = level ? Math.round((Math.atan2(2 * xy, xx - yy) / Math.PI + 1) * directions / 2) % directions : 0;
    const key = level * directions + direction;
    let taps = kernels.get(key);
    if (!taps) kernels.set(key, taps = kernel(width, radius, direction, level));
    stats.fill(0);
    const edge = x < radius * 2 || x >= width - radius * 2 || y < radius * 2 || y >= height - radius * 2;
    for (const tap of taps) {
      if (edge && (x + tap.dx < 0 || x + tap.dx >= width || y + tap.dy < 0 || y + tap.dy >= height)) continue;
      const q = p + tap.offset;
      const r = src[q], g = src[q + 1], b = src[q + 2], alpha = src[q + 3];
      const square = r * r + g * g + b * b;
      const weights = tap.weights;
      for (let j = 0; j < weights.length; j += 2) {
        const k = weights[j], w = weights[j + 1] * alpha;
        stats[k] += w;
        stats[k + 1] += w * r;
        stats[k + 2] += w * g;
        stats[k + 3] += w * b;
        stats[k + 4] += w * square;
      }
    }
    let red = 0, green = 0, blue = 0, sum = 0;
    for (let k = 0; k < stats.length; k += 5) {
      const n = stats[k];
      if (!n) continue;
      const r = stats[k + 1] / n, g = stats[k + 2] / n, b = stats[k + 3] / n;
      const variance = Math.max(0, stats[k + 4] / n - r * r - g * g - b * b);
      const squared = (variance / sharpness) ** 2;
      const confidence = 1 / (1 + squared * squared);
      red += r * confidence;
      green += g * confidence;
      blue += b * confidence;
      sum += confidence;
    }
    data[p] = src[p] + blend * (red / sum - src[p]);
    data[p + 1] = src[p + 1] + blend * (green / sum - src[p + 1]);
    data[p + 2] = src[p + 2] + blend * (blue / sum - src[p + 2]);
  }
}

export const anisotropicKuwahara: ImageEffect = {
  label: "Anisotropic Kuwahara",
  presets: [{ label: "Flow-guided abstraction", values: { radius: 8, anisotropy: 100, blend: 100, sharpness: 12 } }],
  category: "Style",
  parameters: [
    { key: "radius", label: "Radius", type: "number", min: 2, max: 12, default: 5, suffix: "px" },
    { key: "blend", label: "Filter strength", type: "number", min: 0, max: 100, default: 75, suffix: "%" },
    { key: "anisotropy", label: "Anisotropy", type: "number", min: 0, max: 100, default: 100, suffix: "%" },
    { key: "sharpness", label: "Deviation threshold", type: "number", min: 1, max: 100, default: 20 },
  ],
  previewSteps: filter,
  apply(data, amount, values) {
    const steps = filter(data, amount, values);
    while (!steps.next().done) continue;
  },
};
