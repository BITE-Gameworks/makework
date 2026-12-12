// The healing brush: pixels copied from elsewhere, with their color shifted so they meet what is around the painted
// part. The difference between the picture and the copy is known around the part, and spread smoothly across it.

const channels = 4;
// Passes that even out what the coarse fill leaves.
const passes = 60;

const premultiplied = (data: Uint8ClampedArray) => {
  const out = new Float32Array(data.length);
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3]! / 255;
    for (let c = 0; c < 3; c++) out[i + c] = data[i + c]! * a;
    out[i + 3] = data[i + 3]!;
  }
  return out;
};

// Fills the values whose weight is 0 from the ones around them: from a picture of half the size, filled the same way.
function fillIn(values: Float32Array, weight: Float32Array, w: number, h: number) {
  if (w <= 1 && h <= 1) return;
  const [hw, hh] = [Math.ceil(w / 2), Math.ceil(h / 2)];
  const half = new Float32Array(hw * hh * channels);
  const halfWeight = new Float32Array(hw * hh);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    const j = (y >> 1) * hw + (x >> 1);
    halfWeight[j]! += weight[i]!;
    for (let c = 0; c < channels; c++) half[j * channels + c]! += values[i * channels + c]! * weight[i]!;
  }
  for (let j = 0; j < halfWeight.length; j++) {
    if (!halfWeight[j]) continue;
    for (let c = 0; c < channels; c++) half[j * channels + c]! /= halfWeight[j]!;
    halfWeight[j] = 1;
  }
  fillIn(half, halfWeight, hw, hh);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (weight[i]) continue;
    const fx = Math.min(hw - 1, Math.max(0, (x - 0.5) / 2));
    const fy = Math.min(hh - 1, Math.max(0, (y - 0.5) / 2));
    const [x0, y0] = [Math.floor(fx), Math.floor(fy)];
    const [x1, y1] = [Math.min(hw - 1, x0 + 1), Math.min(hh - 1, y0 + 1)];
    const [tx, ty] = [fx - x0, fy - y0];
    for (let c = 0; c < channels; c++)
      values[i * channels + c] = (half[(y0 * hw + x0) * channels + c]! * (1 - tx) + half[(y0 * hw + x1) * channels + c]! * tx) * (1 - ty)
        + (half[(y1 * hw + x0) * channels + c]! * (1 - tx) + half[(y1 * hw + x1) * channels + c]! * tx) * ty;
  }
}

// `picture` with `copy` put in where `amount` (0 to 255 a pixel) says, matched to its surroundings. All RGBA, w x h.
export function healed(picture: Uint8ClampedArray, copy: Uint8ClampedArray, amount: Uint8Array, w: number, h: number): Uint8ClampedArray<ArrayBuffer> {
  const there = premultiplied(picture);
  const from = premultiplied(copy);
  const difference = new Float32Array(there.length);
  const known = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    if (amount[i]) continue;
    known[i] = 1;
    for (let c = 0; c < channels; c++) difference[i * channels + c] = there[i * channels + c]! - from[i * channels + c]!;
  }
  if (known.some((k) => k === 1)) {
    fillIn(difference, known, w, h);
    for (let pass = 0; pass < passes; pass++)
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (known[i]) continue;
        const around = [x > 0 ? i - 1 : i, x < w - 1 ? i + 1 : i, y > 0 ? i - w : i, y < h - 1 ? i + w : i];
        for (let c = 0; c < channels; c++)
          difference[i * channels + c] = (difference[around[0]! * channels + c]! + difference[around[1]! * channels + c]!
            + difference[around[2]! * channels + c]! + difference[around[3]! * channels + c]!) / 4;
      }
  }
  const out = new Uint8ClampedArray(picture);
  for (let i = 0; i < w * h; i++) {
    const k = amount[i]! / 255;
    if (!k) continue;
    const at = i * channels;
    const value = (c: number, most: number) => there[at + c]! * (1 - k) + Math.min(most, Math.max(0, from[at + c]! + difference[at + c]!)) * k;
    const a = value(3, 255);
    for (let c = 0; c < 3; c++) out[at + c] = a > 0 ? Math.min(255, (value(c, 255) * 255) / a) : 0;
    out[at + 3] = a;
  }
  return out;
}
