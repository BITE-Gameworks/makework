import { ShownError } from "../../../../api/client";

type Triple = [number, number, number];
export interface Lut {
  size: number;
  title: string;
  min: Triple;
  max: Triple;
  data: Float32Array;
}

function invalid(): never {
  throw new ShownError("This file is not a valid .cube color lookup table.");
}

export function parseCube(text: string): Lut {
  let title = "", size = 0, linear = false, index = 0;
  let min: Triple = [0, 0, 0], max: Triple = [1, 1, 1];
  let data = new Float32Array(0);
  for (const raw of text.split(/\r\n?|\n/)) {
    const name = /^\s*TITLE\s+"([^"]*)"\s*(?:#.*)?$/i.exec(raw);
    if (name) {
      title = name[1]!;
      continue;
    }
    const line = raw.split("#", 1)[0]!.trim();
    if (!line) continue;
    const fields = line.split(/\s+/);
    const key = fields[0]!.toUpperCase();
    if (key === "LUT_3D_SIZE" || key === "LUT_1D_SIZE") {
      if (size || fields.length !== 2) invalid();
      size = Number(fields[1]);
      linear = key === "LUT_1D_SIZE";
      const length = linear ? size : size ** 3;
      if (!Number.isInteger(size) || size < 2 || length > text.length / 5 || length > 256 ** 3) invalid();
      data = new Float32Array(3 * length);
      continue;
    }
    const domain = key === "DOMAIN_MIN" || key === "DOMAIN_MAX";
    if (domain) fields.shift();
    const values = fields.map(Number) as Triple;
    if (values.length !== 3 || !values.every(n => Number.isFinite(Math.fround(n)))) invalid();
    if (key === "DOMAIN_MIN") min = values;
    else if (key === "DOMAIN_MAX") max = values;
    else {
      if (index >= data.length) invalid();
      data.set(values, index);
      index += 3;
    }
  }
  if (!size || index !== data.length || min.some((n, i) => n >= max[i]!)) invalid();
  if (linear) {
    const sample = (x: number, channel: number) => {
      const p = x * (size - 1) / 32;
      const base = Math.min(Math.floor(p), size - 2), i = 3 * base + channel;
      return data[i]! + (data[i+3]! - data[i]!) * (p - base);
    };
    const cube = new Float32Array(33 ** 3 * 3);
    let i = 0;
    for (let b = 0; b <= 32; b++) for (let g = 0; g <= 32; g++) for (let r = 0; r <= 32; r++) {
      cube[i++] = sample(r, 0);
      cube[i++] = sample(g, 1);
      cube[i++] = sample(b, 2);
    }
    size = 33;
    data = cube;
  }
  return { size, title, min, max, data };
}

export function applyLut(pixels: Uint8ClampedArray, lut: Lut, amount: number): void {
  if (!amount) return;
  const { size, min, max, data } = lut;
  const offsets = new Int32Array(768), fractions = new Float64Array(768);
  for (let c = 0; c < 3; c++) for (let x = 0; x < 256; x++) {
    const p = Math.min(1, Math.max(0, (x/255-min[c]!) / (max[c]!-min[c]!))) * (size-1);
    const base = Math.min(size-2, Math.floor(p));
    offsets[256*c+x] = base * 3 * size ** c;
    fractions[256*c+x] = p - base;
  }
  const green = 3*size, blue = green*size, diagonal = 3+green+blue;
  for (let i = 0; i < pixels.length; i += 4) {
    const r = pixels[i]!, g = 256+pixels[i+1]!, b = 512+pixels[i+2]!;
    const origin = offsets[r]! + offsets[g]! + offsets[b]!;
    let x = fractions[r]!, y = fractions[g]!, z = fractions[b]!;
    let first = 3, middle = green, last = blue;
    // Descending fractions give the order of the three edges through the tetrahedron.
    if (x < y) {
      const tmp = x; x = y; y = tmp;
      first = green; middle = 3;
    }
    if (y < z) {
      const tmp = y; y = z; z = tmp;
      last = middle;
      if (x < y) {
        const swap = x; x = y; y = swap;
        first = blue;
      }
    }
    for (let c = 0; c < 3; c++) {
      const j = origin+c;
      const value = (1-x)*data[j]! + (x-y)*data[j+first]! + (y-z)*data[j+diagonal-last]! + z*data[j+diagonal]!;
      pixels[i+c] = pixels[i+c]! * (1-amount) + value * (255*amount) + 1e-10;
    }
  }
}
