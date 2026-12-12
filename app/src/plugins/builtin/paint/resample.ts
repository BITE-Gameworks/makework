// Resizing pictures without AI: Lanczos (sharp, for photos and paintings), the browser's smoothing, nearest neighbour
// (pixel art keeps its hard edges), or Scale2x (pixel art with its staircases rounded, no new colors).
import { makeCanvas } from "./raster";

export type Resampler = "lanczos" | "smooth" | "nearest" | "scale2x";
export const resamplers: { value: Resampler; label: string }[] = [
  { value: "lanczos", label: "Lanczos (sharp)" },
  { value: "smooth", label: "Smooth" },
  { value: "nearest", label: "Nearest (pixel art)" },
  { value: "scale2x", label: "Scale2x (pixel art, rounder)" },
];

export function resample(source: HTMLCanvasElement, w: number, h: number, how: Resampler): HTMLCanvasElement {
  const out = makeCanvas(w, h);
  const c = out.getContext("2d")!;
  if (how === "scale2x") {
    let image = source.getContext("2d")!.getImageData(0, 0, source.width, source.height);
    while (image.width < w || image.height < h) {
      const next = new ImageData(image.width * 2, image.height * 2);
      scale2x(image.data, image.width, image.height, next.data);
      image = next;
    }
    const large = makeCanvas(image.width, image.height);
    large.getContext("2d")!.putImageData(image, 0, 0);
    c.imageSmoothingEnabled = false;
    c.drawImage(large, 0, 0, w, h);
    return out;
  }
  if (how !== "lanczos") {
    c.imageSmoothingEnabled = how === "smooth";
    c.imageSmoothingQuality = "high";
    c.drawImage(source, 0, 0, w, h);
    return out;
  }
  const from = source.getContext("2d")!.getImageData(0, 0, source.width, source.height);
  const to = c.createImageData(w, h);
  lanczos(from.data, source.width, source.height, to.data, w, h);
  c.putImageData(to, 0, 0);
  return out;
}

// Each pixel becomes four, a corner taking the color of its two neighbours where they agree (Scale2x, also EPX).
export function scale2x(src: Uint8ClampedArray, w: number, h: number, dst: Uint8ClampedArray): void {
  const from = new Uint32Array(src.buffer, src.byteOffset, w * h);
  const to = new Uint32Array(dst.buffer, dst.byteOffset, w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const at = from[i]!;
      const up = y > 0 ? from[i - w]! : at;
      const down = y < h - 1 ? from[i + w]! : at;
      const left = x > 0 ? from[i - 1]! : at;
      const right = x < w - 1 ? from[i + 1]! : at;
      const o = (y * 2 * w + x) * 2;
      const edge = up !== down && left !== right;
      to[o] = edge && left === up ? left : at;
      to[o + 1] = edge && up === right ? right : at;
      to[o + w * 2] = edge && left === down ? left : at;
      to[o + w * 2 + 1] = edge && down === right ? right : at;
    }
}

const lobes = 3;
const sinc = (x: number) => (x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x));
const kernel = (x: number) => (Math.abs(x) < lobes ? sinc(x) * sinc(x / lobes) : 0);

// For each output position, the input positions it takes and their weights (summing to 1). Shrinking widens the
// kernel, so no input pixel is skipped.
function weights(size: number, target: number) {
  const scale = target / size;
  const stretch = Math.max(1, 1 / scale);
  const reach = lobes * stretch;
  return Array.from({ length: target }, (_, i) => {
    const center = (i + 0.5) / scale - 0.5;
    const first = Math.max(0, Math.ceil(center - reach));
    const last = Math.min(size - 1, Math.floor(center + reach));
    const taps: number[] = [];
    const amounts: number[] = [];
    let sum = 0;
    for (let j = first; j <= last; j++) {
      const amount = kernel((j - center) / stretch);
      taps.push(j);
      amounts.push(amount);
      sum += amount;
    }
    return { taps, amounts: amounts.map((a) => a / (sum || 1)) };
  });
}

// Lanczos-3 in two passes on premultiplied colors, so transparent pixels don't bleed their color into edges.
export function lanczos(src: Uint8ClampedArray, sw: number, sh: number, dst: Uint8ClampedArray, dw: number, dh: number): void {
  const premultiplied = new Float32Array(sw * sh * 4);
  for (let i = 0; i < sw * sh; i++) {
    const a = src[i * 4 + 3]! / 255;
    premultiplied[i * 4] = src[i * 4]! * a;
    premultiplied[i * 4 + 1] = src[i * 4 + 1]! * a;
    premultiplied[i * 4 + 2] = src[i * 4 + 2]! * a;
    premultiplied[i * 4 + 3] = src[i * 4 + 3]!;
  }
  const across = weights(sw, dw);
  const wide = new Float32Array(dw * sh * 4);
  for (let y = 0; y < sh; y++)
    for (let x = 0; x < dw; x++) {
      const { taps, amounts } = across[x]!;
      let r = 0, g = 0, b = 0, a = 0;
      for (let k = 0; k < taps.length; k++) {
        const at = (y * sw + taps[k]!) * 4;
        const amount = amounts[k]!;
        r += premultiplied[at]! * amount;
        g += premultiplied[at + 1]! * amount;
        b += premultiplied[at + 2]! * amount;
        a += premultiplied[at + 3]! * amount;
      }
      const to = (y * dw + x) * 4;
      wide[to] = r;
      wide[to + 1] = g;
      wide[to + 2] = b;
      wide[to + 3] = a;
    }
  const down = weights(sh, dh);
  for (let y = 0; y < dh; y++) {
    const { taps, amounts } = down[y]!;
    for (let x = 0; x < dw; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let k = 0; k < taps.length; k++) {
        const at = (taps[k]! * dw + x) * 4;
        const amount = amounts[k]!;
        r += wide[at]! * amount;
        g += wide[at + 1]! * amount;
        b += wide[at + 2]! * amount;
        a += wide[at + 3]! * amount;
      }
      const to = (y * dw + x) * 4;
      const alpha = Math.min(255, Math.max(0, a));
      const unmultiply = alpha > 0 ? 255 / alpha : 0;
      dst[to] = r * unmultiply;
      dst[to + 1] = g * unmultiply;
      dst[to + 2] = b * unmultiply;
      dst[to + 3] = alpha;
    }
  }
}
