import { describe, expect, it } from "vitest";
import { lineCells, pixelCells } from "../../../../src/plugins/builtin/paint/brushes";
import { parseAbr, parseGbr } from "../../../../src/plugins/builtin/paint/brushFiles";
import { colorsOfPixels, parsePalette, parsePaletteText, toGpl } from "../../../../src/plugins/builtin/media/image/palettes";
import { floodMask } from "../../../../src/plugins/builtin/paint/raster";

const bytes = (text: string) => new TextEncoder().encode(text);

describe("palette files", () => {
  it("reads GIMP, JASC, paint.net and hex lists", () => {
    expect(parsePalette("x.gpl", bytes("GIMP Palette\nName: Sunset\n#\n255 0 0\tRed\n  0 128 255 Blue\n"))).toEqual({ name: "Sunset", colors: ["#ff0000", "#0080ff"] });
    expect(parsePalette("x.pal", bytes("JASC-PAL\n0100\n2\n0 0 0\n255 255 255\n")).colors).toEqual(["#000000", "#ffffff"]);
    expect(parsePaletteText("; paint.net\nFF102030\nff405060\n").colors).toEqual(["#102030", "#405060"]);
    expect(parsePalette("lospec.hex", bytes("aabbcc\nAABBCC\n001122\n"))).toEqual({ name: "lospec", colors: ["#aabbcc", "#001122"] });
  });

  it("reads Adobe swatch exchange", () => {
    const parts: number[] = [];
    const u16 = (n: number) => parts.push(n >> 8, n & 255);
    const u32 = (n: number) => { u16(n >>> 16); u16(n & 0xffff); };
    const f32 = (n: number) => { const b = new DataView(new ArrayBuffer(4)); b.setFloat32(0, n); parts.push(...new Uint8Array(b.buffer)); };
    parts.push(0x41, 0x53, 0x45, 0x46); u16(1); u16(0); u32(1);
    u16(1); u32(2 + 4 + 4 + 12 + 2); u16(2); u16(0x41); u16(0);
    parts.push(0x52, 0x47, 0x42, 0x20); f32(1); f32(0.5); f32(0); u16(0);
    expect(parsePalette("swatches.ase", new Uint8Array(parts)).colors).toEqual(["#ff8000"]);
  });

  it("writes GIMP palettes back, and finds an image's colors", () => {
    expect(parsePalette("x.gpl", bytes(toGpl({ name: "Two", colors: ["#010203", "#fffefd"] })))).toEqual({ name: "Two", colors: ["#010203", "#fffefd"] });
    const pixels = new Uint8ClampedArray([255, 0, 0, 255, 255, 0, 0, 255, 0, 0, 255, 255, 9, 9, 9, 0]);
    expect(colorsOfPixels(pixels)).toEqual(["#ff0000", "#0000ff"]);
    expect(colorsOfPixels(pixels, 1)).toBeNull();
  });
});

describe("brush files", () => {
  it("reads a grayscale GIMP brush", () => {
    const name = bytes("Dot\0");
    const header = new DataView(new ArrayBuffer(28));
    [28 + name.length, 2, 2, 1, 1, 0x47494d50, 25].forEach((v, i) => header.setUint32(i * 4, v));
    const file = new Uint8Array([...new Uint8Array(header.buffer), ...name, 0, 255]);
    expect(parseGbr(file)).toEqual({ name: "Dot", width: 2, height: 1, alpha: new Uint8Array([0, 255]), spacing: 0.25 });
  });
});

describe("pixels", () => {
  it("draws lines and pixel brushes cell by cell", () => {
    expect(lineCells(0, 0, 3, 1)).toEqual([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 1 }, { x: 3, y: 1 }]);
    expect(pixelCells(3, false)).toHaveLength(9);
    expect(pixelCells(4, true)).toHaveLength(12);
  });

  it("fills the touching area within the tolerance", () => {
    // 3 x 2: a red pixel splits the top row.
    const px = (r: number) => [r, 0, 0, 255];
    const data = new Uint8ClampedArray([...px(0), ...px(255), ...px(0), ...px(5), ...px(255), ...px(0)]);
    const touching = floodMask(data, 3, 2, 0, 0, 10)!;
    expect([...touching.mask]).toEqual([1, 0, 0, 1, 0, 0]);
    expect([...floodMask(data, 3, 2, 0, 0, 10, false)!.mask]).toEqual([1, 0, 1, 1, 0, 1]);
  });
});

// Big-endian bytes from 1, 2 and 4 byte numbers.
function be(...parts: [number, 1 | 2 | 4][]): number[] {
  return parts.flatMap(([value, size]) => Array.from({ length: size }, (_, i) => (value >>> ((size - 1 - i) * 8)) & 255));
}
const sample = (width: number, height: number, compression: number, pixels: number[]) =>
  [...be([0, 4], [0, 4], [height, 4], [width, 4], [8, 2], [compression, 1]), ...pixels];

describe("Photoshop brushes", () => {
  it("reads version 2 sampled brushes with their names, skipping computed ones", () => {
    const name = [...be([4, 4]), ...[..."Dot\0"].flatMap((c) => be([c.charCodeAt(0), 2]))];
    const sampled = [...be([0, 4], [30, 2]), ...name, 1, ...be([0, 2], [0, 2], [0, 2], [0, 2]), ...sample(2, 1, 0, [0, 255])];
    const computed = [1, 2, 3];
    const file = new Uint8Array([...be([2, 2], [2, 2], [1, 2], [computed.length, 4]), ...computed, ...be([2, 2], [sampled.length, 4]), ...sampled]);
    expect(parseAbr(file, "set")).toEqual([{ name: "Dot", width: 2, height: 1, alpha: new Uint8Array([0, 255]), spacing: 0.3 }]);
  });

  it("reads packed brushes from the samp section of newer files", () => {
    // Row 1: 3 copies of 200; row 2: the literal bytes 1, 2, 3.
    const pixels = [...be([2, 2], [4, 2]), 0xfe, 200, 2, 1, 2, 3];
    const brush = [...new Array(47).fill(0), ...sample(3, 2, 1, pixels)];
    const padded = [...brush, ...new Array((4 - (brush.length % 4)) % 4).fill(0)];
    const samp = [...be([brush.length, 4]), ...padded];
    const other = [..."8BIMdesc"].map((c) => c.charCodeAt(0)).concat(be([2, 4]), [0, 0]);
    const file = new Uint8Array([...be([6, 2], [1, 2]), ...other, ..."8BIMsamp"].map((c) => (typeof c === "string" ? c.charCodeAt(0) : c))
      .concat(be([samp.length, 4]), samp));
    const [read] = parseAbr(file, "set");
    expect(read.name).toBe("set 1");
    expect([read.width, read.height]).toEqual([3, 2]);
    expect([...read.alpha]).toEqual([200, 200, 200, 1, 2, 3]);
  });
});
