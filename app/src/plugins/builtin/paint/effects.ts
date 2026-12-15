import type { ImageEffect } from "../../types";

function random(x: number, y: number) {
  let n = Math.imul(x, 374761393) + Math.imul(y, 668265263);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

function voronoi(x: number, y: number) {
  let distance = 1;
  for (let j = Math.floor(y) - 1; j <= Math.floor(y) + 1; j++) {
    for (let i = Math.floor(x) - 1; i <= Math.floor(x) + 1; i++) {
      const dx = x - i - random(i, j);
      const dy = y - j - random(i + 19, j + 31);
      distance = Math.min(distance, dx * dx + dy * dy);
    }
  }
  return Math.sqrt(distance);
}

function simplex(x: number, y: number) {
  const skew = (x + y) * (Math.sqrt(3) - 1) / 2;
  const i = Math.floor(x + skew), j = Math.floor(y + skew);
  const g = (3 - Math.sqrt(3)) / 6;
  const corner = (u: number, v: number) => {
    const dx = x - u + (u + v) * g, dy = y - v + (u + v) * g;
    const angle = random(u, v) * 2 * Math.PI;
    return Math.max(0, 0.5 - dx * dx - dy * dy) ** 4 * (dx * Math.cos(angle) + dy * Math.sin(angle));
  };
  return 0.5 + 45 * (corner(i, j) + (x - i > y - j ? corner(i + 1, j) : corner(i, j + 1)) + corner(i + 1, j + 1));
}

function noise(label: string, sample: typeof simplex): ImageEffect {
  return { label, apply({ data, width, height }, amount) {
    const scale = 2 + amount * 126;
    for (let y = 0, k = 0; y < height; y++) for (let x = 0; x < width; x++, k += 4) {
      data[k] = data[k + 1] = data[k + 2] = 255 * sample(x / scale, y / scale);
      data[k + 3] = 255;
    }
  } };
}

function blur(label: string, gaussian: boolean): ImageEffect {
  return { label, apply({ data, width, height }, amount) {
    const radius = Math.ceil(amount * 10);
    const weights = Array.from({ length: radius * 2 + 1 }, (_, i) =>
      gaussian ? Math.exp(-3 * ((i - radius) / radius) ** 2) : 1);
    const total = weights.reduce((a, b) => a + b);
    const temp = new Uint8ClampedArray(data.length);
    for (const horizontal of [true, false]) {
      const src = horizontal ? data : temp, dst = horizontal ? temp : data;
      const size = horizontal ? width : height, stride = horizontal ? 4 : width * 4;
      for (let k = 0; k < data.length; k += 4) {
        const pos = horizontal ? k / 4 % width : Math.floor(k / stride);
        let r = 0, g = 0, b = 0, a = 0;
        for (let d = -radius; d <= radius; d++) {
          const p = k + (Math.min(size - 1, Math.max(0, pos + d)) - pos) * stride;
          const w = weights[d + radius] * src[p + 3];
          a += w;
          r += src[p] * w;
          g += src[p + 1] * w;
          b += src[p + 2] * w;
        }
        dst[k] = r / a;
        dst[k + 1] = g / a;
        dst[k + 2] = b / a;
        dst[k + 3] = a / total;
      }
    }
  } };
}

function surface(label: string, mode: "normal" | "emboss" | "relief" | "bevel"): ImageEffect {
  return { label, apply({ data, width, height }, amount) {
    const src = data.slice();
    const depth = (k: number) => mode === "bevel" ? src[k + 3] : (src[k] + 2 * src[k + 1] + src[k + 2]) / 4;
    const step = mode === "bevel" ? Math.ceil(amount * 6) : 1;
    for (let y = 0, k = 0; y < height; y++) for (let x = 0; x < width; x++, k += 4) {
      const dx = depth(k - 4 * Math.min(step, x)) - depth(k + 4 * Math.min(step, width - 1 - x));
      const dy = depth(k - 4 * width * Math.min(step, y)) - depth(k + 4 * width * Math.min(step, height - 1 - y));
      if (mode === "normal") {
        const z = 32 / amount, scale = 127.5 / Math.hypot(dx, dy, z);
        data[k] = 127.5 + dx * scale;
        data[k + 1] = 127.5 - dy * scale;
        data[k + 2] = 127.5 + z * scale;
      } else {
        for (let c = k; c < k + 3; c++) data[c] = (mode === "emboss" ? 128 : src[c]) + (dx + dy) * amount;
      }
    }
  } };
}

function smooth(kuwahara: boolean): ImageEffect {
  return { label: kuwahara ? "Kuwahara" : "Denoise", apply({ data, width, height }, amount) {
    const src = data.slice(), radius = kuwahara ? Math.ceil(amount * 4) : 1;
    for (let y = 0, k = 0; y < height; y++) for (let x = 0; x < width; x++, k += 4) {
      let best = Infinity;
      for (let q = 0; q < (kuwahara ? 4 : 1); q++) {
        let r = 0, g = 0, b = 0, squares = 0, n = 0;
        const top = kuwahara && (q & 2) ? y : y - radius;
        const left = kuwahara && (q & 1) ? x : x - radius;
        const span = kuwahara ? radius : 2;
        for (let j = Math.max(0, top); j <= Math.min(height - 1, top + span); j++) {
          for (let i = Math.max(0, left); i <= Math.min(width - 1, left + span); i++) {
            const p = 4 * (j * width + i);
            if (!src[p + 3]) continue;
            if (!kuwahara && Math.abs(src[p] - src[k]) + Math.abs(src[p + 1] - src[k + 1]) + Math.abs(src[p + 2] - src[k + 2]) > amount * 384) continue;
            r += src[p];
            g += src[p + 1];
            b += src[p + 2];
            squares += src[p] ** 2 + src[p + 1] ** 2 + src[p + 2] ** 2;
            n++;
          }
        }
        const variance = squares / n - (r * r + g * g + b * b) / (n * n);
        if (variance < best) {
          best = variance;
          data[k] = r / n;
          data[k + 1] = g / n;
          data[k + 2] = b / n;
        }
      }
    }
  } };
}

export const effects: ImageEffect[] = [
  noise("Voronoi noise", voronoi), noise("Simplex noise", simplex), smooth(false),
  blur("Gaussian blur", true), blur("Box blur", false),
  surface("Emboss", "emboss"), surface("Relief", "relief"), surface("Bevel", "bevel"),
  { label: "Glitch", apply({ data, width, height }, amount) {
    const src = data.slice();
    for (let y = 0; y < height; y++) {
      const shift = Math.round((random(1, y >> 3) - 0.5) * amount * width / 3);
      for (let x = 0; x < width; x++) {
        const k = 4 * (y * width + x);
        data[k] = src[4 * (y * width + (x + shift + width) % width)];
        data[k + 2] = src[4 * (y * width + (x - shift + width) % width) + 2];
      }
    }
  } }, smooth(true), surface("Depth to normal map", "normal"),
];

export function pasteAlpha(data: Uint8ClampedArray, mask: Uint8ClampedArray) {
  for (let i = 0; i < data.length; i += 4)
    data[i + 3] = (mask[i] + 2 * mask[i + 1] + mask[i + 2]) * mask[i + 3] / 1020;
}
