import { clampRegion, makeCanvas, type Region } from "./raster";

export const modifiers = [
  { key: "mix", label: "Mix pigments", icon: "paint-picker" },
  { key: "wet", label: "Wet watercolor", icon: "paint-blur" },
  { key: "drip", label: "Dripping paint", icon: "paint-bucket" },
  { key: "canvas", label: "Canvas texture", icon: "paint-tiled" },
] as const;

export type Modifiers = Record<typeof modifiers[number]["key"], boolean>;

const maxDrip = 36;

function grain(x: number, y: number) {
  const n = Math.imul(x, 15485863) ^ Math.imul(y, 32452843);
  return (Math.imul(n ^ (n >>> 13), 1597334677) >>> 0) / 4294967296;
}

function drip(data: Uint8ClampedArray, { w, h, x, y }: Region) {
  for (let col = 0; col < w; col++) {
    for (let row = h - 2; row >= 0; row--) {
      const i = 4 * (row * w + col);
      if (data[i + 3] < 64 || data[i + 4 * w + 3]) continue;
      const seed = grain(x + col, y + row);
      if (seed > 0.09) continue;
      const length = 4 + Math.floor((maxDrip - 4) * seed / 0.09);
      for (let d = 1; d <= length && row + d < h; d++) {
        const p = i + 4 * w * d;
        if (data[p + 3]) break;
        data.set(data.subarray(i, i + 3), p);
        data[p + 3] = data[i + 3] * (d === length ? 0.9 : 0.7 - 0.4 * d / length);
      }
    }
  }
}

function diffuse(data: Uint8ClampedArray, { w, h }: Region) {
  const src = data.slice();
  for (let y = 0, k = 0; y < h; y++) for (let x = 0; x < w; x++, k += 4) {
    let a = 0, r = 0, g = 0, b = 0;
    for (let j = Math.max(0, y - 1); j <= Math.min(h - 1, y + 1); j++) {
      for (let i = Math.max(0, x - 1); i <= Math.min(w - 1, x + 1); i++) {
        const p = 4 * (j * w + i), weight = src[p + 3];
        a += weight;
        r += weight * src[p];
        g += weight * src[p + 1];
        b += weight * src[p + 2];
      }
    }
    if (!a) continue;
    data[k] = r / a;
    data[k + 1] = g / a;
    data[k + 2] = b / a;
    data[k + 3] = (src[k + 3] * 0.25 + a / 12) * (1 - 0.55 * src[k + 3] / 255);
  }
}

export function modifyPixels(data: Uint8ClampedArray, base: Uint8ClampedArray | undefined, region: Region, options: Modifiers) {
  if (options.drip) drip(data, region);
  if (options.wet) diffuse(data, region);
  for (let i = 0; i < data.length; i += 4) {
    if (!data[i + 3]) continue;
    if (options.mix && base?.[i + 3]) {
      const strength = base[i + 3] / 255;
      const yellow = (p: Uint8ClampedArray) => Math.max(0, Math.min(p[i], p[i + 1]) - p[i + 2]);
      const blue = (p: Uint8ClampedArray) => Math.max(0, p[i + 2] - Math.max(p[i], p[i + 1]));
      const green = (yellow(data) * blue(base) + yellow(base) * blue(data)) / 510;
      for (let c = i; c < i + 3; c++) {
        const mixed = Math.sqrt((data[c] + 16) * (base[c] + 16)) - 16;
        data[c] += strength * (mixed + (c === i + 1 ? green : 0) - data[c]);
      }
    }
    if (options.canvas) {
      const x = region.x + i / 4 % region.w, y = region.y + Math.floor(i / 4 / region.w);
      const weave = (x % 4 === 0 || y % 4 === 0) ? 0.55 : 0.85;
      data[i + 3] *= weave + grain(x, y) * 0.15;
    }
  }
}

export function modifyStroke(stroke: HTMLCanvasElement, layer: HTMLCanvasElement | null | undefined, bounds: Region, options: Modifiers) {
  if (!Object.values(options).some(Boolean)) return bounds;
  const pad = options.wet ? 1 : 0;
  const region = clampRegion({
    x: bounds.x - pad, y: bounds.y - pad, w: bounds.w + 2 * pad, h: bounds.h + 2 * pad + (options.drip ? maxDrip : 0),
  }, stroke.width, stroke.height)!;
  const { x, y, w, h } = region;
  const ctx = stroke.getContext("2d")!;
  const image = ctx.getImageData(x, y, w, h);
  const base = options.mix ? layer?.getContext("2d")!.getImageData(x, y, w, h).data : undefined;
  modifyPixels(image.data, base, region, options);
  // putImageData ignores the selection clip on the stroke.
  const patch = makeCanvas(w, h);
  patch.getContext("2d")!.putImageData(image, 0, 0);
  ctx.clearRect(x, y, w, h);
  ctx.drawImage(patch, x, y);
  return region;
}
