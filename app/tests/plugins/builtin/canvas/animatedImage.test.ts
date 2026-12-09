import { unzlibSync } from "fflate";
import { describe, expect, it } from "vitest";
import { encodeApng, encodeGif } from "../../../../src/plugins/builtin/canvas/animatedImage";

const frame = (width: number, height: number, color: (x: number, y: number) => [number, number, number, number]) => {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) data.set(color(x, y), (y * width + x) * 4);
  return data;
};

const chunks = (bytes: Uint8Array) => {
  const view = new DataView(bytes.buffer);
  const out: { type: string; data: Uint8Array }[] = [];
  for (let at = 8; at < bytes.length;) {
    const length = view.getUint32(at);
    out.push({ type: String.fromCharCode(...bytes.subarray(at + 4, at + 8)), data: bytes.subarray(at + 8, at + 8 + length) });
    at += 12 + length;
  }
  return out;
};

// Decodes GIF image data: LZW codes from the sub-blocks.
function gifIndices(bytes: Uint8Array, at: number, count: number): { indices: number[]; next: number } {
  const minSize = bytes[at++];
  const data: number[] = [];
  while (bytes[at] !== 0) {
    const length = bytes[at];
    data.push(...bytes.subarray(at + 1, at + 1 + length));
    at += length + 1;
  }
  const clear = 1 << minSize;
  let size = minSize + 1;
  let table: number[][] = [];
  const reset = () => {
    table = Array.from({ length: clear + 2 }, (_, i) => [i]);
    size = minSize + 1;
  };
  reset();
  const out: number[] = [];
  let bit = 0;
  let previous: number[] | null = null;
  while (out.length < count) {
    let code = 0;
    for (let i = 0; i < size; i++, bit++) code |= ((data[bit >> 3] >> (bit & 7)) & 1) << i;
    if (code === clear) {
      reset();
      previous = null;
      continue;
    }
    if (code === clear + 1) break;
    const entry: number[] = code < table.length ? table[code] : [...previous!, previous![0]];
    out.push(...entry);
    if (previous) table.push([...previous, entry[0]]);
    if (table.length === 1 << size && size < 12) size++;
    previous = entry;
  }
  return { indices: out, next: at + 1 };
}

describe("animated images", () => {
  it("writes an APNG whose frames hold the pixels", async () => {
    const red = frame(3, 2, () => [255, 0, 0, 255]);
    const clear = frame(3, 2, (x) => (x === 1 ? [0, 0, 255, 128] : [0, 0, 0, 0]));
    const bytes = new Uint8Array(await encodeApng({ width: 3, height: 2, frames: [red, clear], delay: 80, loop: true }).arrayBuffer());
    const list = chunks(bytes);
    expect(list.map((c) => c.type)).toEqual(["IHDR", "acTL", "fcTL", "IDAT", "fcTL", "fdAT", "IEND"]);
    const raw = unzlibSync(list[5].data.subarray(4));
    expect([...raw.subarray(1 + 4, 1 + 8)]).toEqual([0, 0, 255, 128]);
    const sequence = (c: { data: Uint8Array }) => new DataView(c.data.buffer, c.data.byteOffset).getUint32(0);
    expect([list[2], list[4], list[5]].map(sequence)).toEqual([0, 1, 2]);
  });

  it("writes a GIF whose codes decode to the frame, transparent pixels at index 0", async () => {
    const width = 70;
    const height = 70;
    const pixels = frame(width, height, (x, y) => (x < 5 ? [0, 0, 0, 0] : [x * 3, y * 3, (x + y) % 256, 255]));
    const bytes = new Uint8Array(await encodeGif({ width, height, frames: [pixels], delay: 100, loop: false }).arrayBuffer());
    expect(String.fromCharCode(...bytes.subarray(0, 6))).toBe("GIF89a");
    // Header 13, graphic control 8, descriptor 10, local table 768.
    const start = 13 + 8 + 10 + 768;
    const table = bytes.subarray(13 + 8 + 10, start);
    const { indices, next } = gifIndices(bytes, start, width * height);
    expect(indices).toHaveLength(width * height);
    expect(bytes[next]).toBe(0x3b);
    expect(indices[0]).toBe(0);
    const at = 40 * width + 30;
    const i = indices[at];
    expect(i).toBeGreaterThan(0);
    const color = [table[i * 3], table[i * 3 + 1], table[i * 3 + 2]];
    expect(Math.abs(color[0] - pixels[at * 4])).toBeLessThan(40);
    expect(Math.abs(color[1] - pixels[at * 4 + 1])).toBeLessThan(40);
  });
});
