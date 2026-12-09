// Brush files: GIMP brushes (.gbr) and Photoshop brushes (.abr), read into alpha masks.
export interface BrushImage {
  name: string;
  width: number;
  height: number;
  alpha: Uint8Array;     // width * height, 255 paints fully
  spacing: number;       // a fraction of the size
}

export function parseGbr(bytes: Uint8Array): BrushImage {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const headerSize = view.getUint32(0);
  const version = view.getUint32(4);
  const width = view.getUint32(8);
  const height = view.getUint32(12);
  const depth = view.getUint32(16);
  if (version !== 2 || view.getUint32(20) !== 0x47494d50 || !width || !height || (depth !== 1 && depth !== 4) || width * height > 4096 * 4096)
    throw new Error("This isn't a GIMP brush this app can read.");
  const spacing = view.getUint32(24);
  const name = new TextDecoder().decode(bytes.subarray(28, headerSize)).replace(/\0.*$/s, "").trim();
  const pixels = bytes.subarray(headerSize, headerSize + width * height * depth);
  if (pixels.length < width * height * depth) throw new Error("The brush file is cut short.");
  const alpha = new Uint8Array(width * height);
  for (let i = 0; i < width * height; i++) alpha[i] = depth === 1 ? pixels[i] : pixels[i * 4 + 3];
  return { name: name || "Brush", width, height, alpha, spacing: Math.max(1, spacing) / 100 };
}

const maxAbrBrushes = 200;
const maxAbrSide = 5000;

// A reader of big-endian numbers that fails plainly when the file ends early.
class Reader {
  private readonly view: DataView;
  constructor(readonly bytes: Uint8Array, public at = 0) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  private need(n: number) {
    if (this.at + n > this.bytes.length) throw new Error("The brush file is cut short.");
  }
  u8() { this.need(1); return this.view.getUint8(this.at++); }
  u16() { this.need(2); const v = this.view.getUint16(this.at); this.at += 2; return v; }
  i16() { this.need(2); const v = this.view.getInt16(this.at); this.at += 2; return v; }
  u32() { this.need(4); const v = this.view.getUint32(this.at); this.at += 4; return v; }
  i32() { this.need(4); const v = this.view.getInt32(this.at); this.at += 4; return v; }
  text(n: number) { this.need(n); const v = new TextDecoder("latin1").decode(this.bytes.subarray(this.at, this.at + n)); this.at += n; return v; }
  // A length in UTF-16 characters, then the characters (big-endian, ending in a 0).
  ucs2() {
    const length = this.u32();
    this.need(length * 2);
    let out = "";
    for (let i = 0; i < length; i++) out += String.fromCharCode(this.u16());
    return out.replace(/\0+$/, "");
  }
  skip(n: number) { this.need(n); this.at += n; }
}

// A sampled brush's image: its bounds, bit depth and compression, then the pixels (RLE is PackBits by row).
function readSample(r: Reader, name: string, spacing: number): BrushImage {
  const top = r.i32();
  const left = r.i32();
  const bottom = r.i32();
  const right = r.i32();
  const depth = r.u16();
  const compression = r.u8();
  const width = right - left;
  const height = bottom - top;
  if (width <= 0 || height <= 0 || width > maxAbrSide || height > maxAbrSide) throw new Error("A brush in the file has a size this app can't read.");
  if (depth !== 8 && depth !== 16) throw new Error(`A brush in the file has ${depth} bits per pixel, which this app can't read.`);
  const alpha = new Uint8Array(width * height);
  if (compression === 0) {
    const step = depth / 8;
    for (let i = 0; i < width * height; i++) {
      alpha[i] = r.u8();
      if (step === 2) r.skip(1);
    }
  } else {
    if (depth !== 8) throw new Error("Packed 16 bit brushes aren't supported.");
    const rows: number[] = [];
    for (let y = 0; y < height; y++) rows.push(r.u16());
    for (let y = 0; y < height; y++) {
      const end = r.at + rows[y];
      let x = 0;
      while (r.at < end && x < width) {
        const n = r.u8();
        if (n < 128) for (let k = 0; k <= n; k++) { const v = r.u8(); if (x < width) alpha[y * width + x++] = v; }
        else if (n > 128) { const v = r.u8(); for (let k = 0; k < 257 - n && x < width; k++) alpha[y * width + x++] = v; }
      }
      r.at = end;
    }
  }
  return { name, width, height, alpha, spacing };
}

// Photoshop brushes: versions 1 and 2 list brushes one after another (only sampled ones have pixels); versions 6 and
// later keep the pixels in an "8BIM samp" section. Names of newer brushes live in a descriptor this doesn't read, so
// they are numbered after the file.
export function parseAbr(bytes: Uint8Array, fileName: string): BrushImage[] {
  const r = new Reader(bytes);
  const version = r.u16();
  const found: BrushImage[] = [];
  if (version === 1 || version === 2) {
    const count = r.u16();
    for (let i = 0; i < count && found.length < maxAbrBrushes; i++) {
      const type = r.u16();
      const size = r.u32();
      const next = r.at + size;
      if (type === 2) {
        r.u32();
        const spacing = r.u16();
        const name = version === 2 ? r.ucs2() : "";
        r.u8();
        r.skip(8);
        found.push(readSample(r, name || `${fileName} ${found.length + 1}`, Math.max(1, spacing) / 100));
      }
      r.at = next;
    }
  } else if (version >= 6 && version <= 10) {
    const subversion = r.u16();
    let samples = -1;
    let end = 0;
    while (r.at + 12 <= bytes.length) {
      if (r.text(4) !== "8BIM") break;
      const key = r.text(4);
      const length = r.u32();
      if (key === "samp") {
        samples = r.at;
        end = r.at + length;
        break;
      }
      r.skip(length + (length % 2));
    }
    if (samples < 0) throw new Error("This Photoshop brush file has no brush images (only computed brushes).");
    r.at = samples;
    while (r.at + 4 <= end && found.length < maxAbrBrushes) {
      const length = r.u32();
      const next = r.at + length + ((4 - (length % 4)) % 4);
      r.skip(subversion === 1 ? 47 : 301);
      found.push(readSample(r, `${fileName} ${found.length + 1}`, 0.25));
      r.at = next;
    }
  } else throw new Error(`This is a Photoshop brush file of version ${version}, which this app can't read.`);
  if (!found.length) throw new Error("This Photoshop brush file has no brush images (only computed brushes).");
  return found;
}
