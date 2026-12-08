// Animated GIF and APNG files from frames of RGBA pixels, all the same size.
import { zlibSync } from "fflate";

export interface AnimationFrames {
  width: number;
  height: number;
  frames: Uint8ClampedArray[];   // RGBA, width * height * 4 each
  delay: number;                 // ms per frame
  loop: boolean;                 // false plays once
}

const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of data) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

function bytes(size: number, write: (view: DataView) => void): Uint8Array {
  const out = new Uint8Array(size);
  write(new DataView(out.buffer));
  return out;
}

// Each row starts with filter 0 (none); deflate does the rest.
function pngPixels(rgba: Uint8ClampedArray, width: number, height: number): Uint8Array {
  const stride = width * 4;
  const raw = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  return zlibSync(raw, { level: 9 });
}

const pngSignature = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

export function encodeApng(a: AnimationFrames): Blob {
  const { width, height } = a;
  const parts: Uint8Array[] = [pngSignature, chunk("IHDR", bytes(13, (v) => {
    v.setUint32(0, width);
    v.setUint32(4, height);
    v.setUint8(8, 8);
    v.setUint8(9, 6);
  }))];
  parts.push(chunk("acTL", bytes(8, (v) => {
    v.setUint32(0, a.frames.length);
    v.setUint32(4, a.loop ? 0 : 1);
  })));
  let sequence = 0;
  a.frames.forEach((frame, i) => {
    parts.push(chunk("fcTL", bytes(26, (v) => {
      v.setUint32(0, sequence++);
      v.setUint32(4, width);
      v.setUint32(8, height);
      v.setUint16(20, Math.max(1, Math.round(a.delay)));
      v.setUint16(22, 1000);
      // Dispose to transparent and replace, so each frame shows alone.
      v.setUint8(24, 1);
      v.setUint8(25, 0);
    })));
    const data = pngPixels(frame, width, height);
    if (i === 0) parts.push(chunk("IDAT", data));
    else {
      const fdat = new Uint8Array(4 + data.length);
      new DataView(fdat.buffer).setUint32(0, sequence++);
      fdat.set(data, 4);
      parts.push(chunk("fdAT", fdat));
    }
  });
  parts.push(chunk("IEND", new Uint8Array()));
  return new Blob(parts as BlobPart[], { type: "image/apng" });
}

// GIF has 256 colors a frame: index 0 is transparent, the rest come from the frame. Colors are counted in 5 bits a
// channel; a frame with few colors keeps them exactly, others get a median cut palette.
const maxColors = 255;
const bucket = (r: number, g: number, b: number) => ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
const opaque = (alpha: number) => alpha >= 128;

interface Palette {
  colors: number[];               // 0xrrggbb, index 1 on
  index: (r: number, g: number, b: number) => number;
}

function exactPalette(rgba: Uint8ClampedArray): Palette | null {
  const seen = new Map<number, number>();
  for (let i = 0; i < rgba.length; i += 4) {
    if (!opaque(rgba[i + 3])) continue;
    const color = (rgba[i] << 16) | (rgba[i + 1] << 8) | rgba[i + 2];
    if (!seen.has(color)) {
      if (seen.size === maxColors) return null;
      seen.set(color, seen.size + 1);
    }
  }
  return { colors: [...seen.keys()], index: (r, g, b) => seen.get((r << 16) | (g << 8) | b)! };
}

function medianCutPalette(rgba: Uint8ClampedArray): Palette {
  const counts = new Uint32Array(32768);
  const sums = new Float64Array(32768 * 3);
  for (let i = 0; i < rgba.length; i += 4) {
    if (!opaque(rgba[i + 3])) continue;
    const k = bucket(rgba[i], rgba[i + 1], rgba[i + 2]);
    counts[k]++;
    sums[k * 3] += rgba[i];
    sums[k * 3 + 1] += rgba[i + 1];
    sums[k * 3 + 2] += rgba[i + 2];
  }
  const used: number[] = [];
  for (let k = 0; k < counts.length; k++) if (counts[k]) used.push(k);
  const channel = (k: number, c: number) => (k >> (10 - c * 5)) & 31;
  const boxes: number[][] = [used];
  while (boxes.length < maxColors) {
    let widest = -1;
    let axis = 0;
    let span = 0;
    boxes.forEach((box, i) => {
      if (box.length < 2) return;
      for (let c = 0; c < 3; c++) {
        let lo = 31;
        let hi = 0;
        for (const k of box) {
          lo = Math.min(lo, channel(k, c));
          hi = Math.max(hi, channel(k, c));
        }
        if (hi - lo > span) [widest, axis, span] = [i, c, hi - lo];
      }
    });
    if (widest < 0) break;
    const box = boxes[widest].sort((a, b) => channel(a, axis) - channel(b, axis));
    const half = box.reduce((sum, k) => sum + counts[k], 0) / 2;
    let at = 0;
    for (let seen = 0; at < box.length - 1 && seen + counts[box[at]] < half; at++) seen += counts[box[at]];
    boxes.splice(widest, 1, box.slice(0, Math.max(1, at)), box.slice(Math.max(1, at)));
  }
  const colors = boxes.map((box) => {
    let n = 0;
    let r = 0;
    let g = 0;
    let b = 0;
    for (const k of box) {
      n += counts[k];
      r += sums[k * 3];
      g += sums[k * 3 + 1];
      b += sums[k * 3 + 2];
    }
    return (Math.round(r / n) << 16) | (Math.round(g / n) << 8) | Math.round(b / n);
  });
  const nearest = new Int16Array(32768).fill(-1);
  return {
    colors,
    index: (r, g, b) => {
      const k = bucket(r, g, b);
      if (nearest[k] < 0) {
        let best = 0;
        let distance = Infinity;
        colors.forEach((c, i) => {
          const d = ((c >> 16) - r) ** 2 + (((c >> 8) & 255) - g) ** 2 + ((c & 255) - b) ** 2;
          if (d < distance) [best, distance] = [i, d];
        });
        nearest[k] = best + 1;
      }
      return nearest[k];
    },
  };
}

// Variable width LZW codes, packed low bits first into sub-blocks of at most 255 bytes.
function lzw(indices: Uint8Array, minCodeSize: number): Uint8Array {
  const clear = 1 << minCodeSize;
  const end = clear + 1;
  const out: number[] = [];
  let bits = 0;
  let pending = 0;
  let size = minCodeSize + 1;
  const write = (code: number) => {
    pending |= code << bits;
    bits += size;
    while (bits >= 8) {
      out.push(pending & 255);
      pending >>>= 8;
      bits -= 8;
    }
  };
  let table = new Map<number, number>();
  let next = end + 1;
  write(clear);
  let prefix = indices[0];
  for (let i = 1; i < indices.length; i++) {
    const k = indices[i];
    const key = (prefix << 8) | k;
    const found = table.get(key);
    if (found !== undefined) {
      prefix = found;
      continue;
    }
    write(prefix);
    if (next === 4096) {
      write(clear);
      table = new Map();
      next = end + 1;
      size = minCodeSize + 1;
    } else {
      // The decoder widens its codes one code later than the table grows, so widen after writing.
      if (next === 1 << size) size++;
      table.set(key, next++);
    }
    prefix = k;
  }
  write(prefix);
  write(end);
  if (bits > 0) out.push(pending & 255);
  const blocks: number[] = [];
  for (let at = 0; at < out.length; at += 255) {
    const block = out.slice(at, at + 255);
    blocks.push(block.length, ...block);
  }
  blocks.push(0);
  return new Uint8Array(blocks);
}

export function encodeGif(a: AnimationFrames): Blob {
  const { width, height } = a;
  const head: number[] = [...new TextEncoder().encode("GIF89a")];
  const word = (list: number[], v: number) => list.push(v & 255, (v >> 8) & 255);
  word(head, width);
  word(head, height);
  head.push(0, 0, 0);
  // Repeats forever with this block, plays once without it.
  if (a.loop) head.push(0x21, 0xff, 11, ...new TextEncoder().encode("NETSCAPE2.0"), 3, 1, 0, 0, 0);
  const parts: Uint8Array[] = [new Uint8Array(head)];
  const delay = Math.max(2, Math.round(a.delay / 10));
  for (const rgba of a.frames) {
    const palette = exactPalette(rgba) ?? medianCutPalette(rgba);
    const indices = new Uint8Array(width * height);
    for (let p = 0, i = 0; p < indices.length; p++, i += 4)
      indices[p] = opaque(rgba[i + 3]) ? palette.index(rgba[i], rgba[i + 1], rgba[i + 2]) : 0;
    const frame: number[] = [0x21, 0xf9, 4, (2 << 2) | 1];
    word(frame, delay);
    frame.push(0, 0, 0x2c);
    word(frame, 0);
    word(frame, 0);
    word(frame, width);
    word(frame, height);
    // A local table of 256 colors.
    frame.push(0x80 | 7, 0, 0, 0);
    for (let i = 0; i < 255; i++) {
      const c = palette.colors[i] ?? 0;
      frame.push(c >> 16, (c >> 8) & 255, c & 255);
    }
    frame.push(8);
    parts.push(new Uint8Array(frame), lzw(indices, 8));
  }
  parts.push(new Uint8Array([0x3b]));
  return new Blob(parts as BlobPart[], { type: "image/gif" });
}
