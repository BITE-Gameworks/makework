import { expect, it } from "vitest";
import { imageSpace, parseImageSize } from "../../src/core/imageSize";

const bytes = (...parts: (string | number[])[]) =>
  new Uint8Array(parts.flatMap((part) => (typeof part === "string" ? [...part].map((c) => c.charCodeAt(0)) : part)));
const frame = [0xff, 0xc2, 0, 17, 8, 0x05, 0xdc, 0x07, 0x94, 3, 0, 0, 0];

it("reads the size of each kind of image from its first bytes", () => {
  expect(parseImageSize(bytes([0x89], "PNG\r\n", [0x1a, 0x0a, 0, 0, 0, 13], "IHDR", [0, 0, 0x07, 0x94, 0, 0, 0x05, 0xdc]))).toEqual({ width: 1940, height: 1500 });
  expect(parseImageSize(bytes("GIF89a", [0x40, 1, 0xf0, 0]))).toEqual({ width: 320, height: 240 });
  expect(parseImageSize(bytes("RIFF", [0, 0, 0, 0], "WEBPVP8X", [10, 0, 0, 0, 0, 0, 0, 0, 0x3f, 1, 0, 0xef, 0, 0]))).toEqual({ width: 320, height: 240 });
  expect(parseImageSize(bytes("RIFF", [0, 0, 0, 0], "WEBPVP8 ", [0, 0, 0, 0, 0, 0, 0, 0x9d, 1, 0x2a, 0x40, 1, 0xf0, 0]))).toEqual({ width: 320, height: 240 });
  const bits = 319 | (239 << 14);
  expect(parseImageSize(bytes("RIFF", [0, 0, 0, 0], "WEBPVP8L", [0, 0, 0, 0, 0x2f, bits & 255, (bits >> 8) & 255, (bits >> 16) & 255, bits >>> 24, 0, 0, 0, 0, 0]))).toEqual({ width: 320, height: 240 });
  expect(parseImageSize(bytes([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0], frame))).toEqual({ width: 1940, height: 1500 });
});

it("swaps the sides of a photo taken on its side", () => {
  const exif = (orientation: number) => bytes([0xff, 0xd8, 0xff, 0xe1, 0, 34], "Exif", [0, 0], "II", [42, 0, 8, 0, 0, 0, 1, 0, 0x12, 1, 3, 0, 1, 0, 0, 0, orientation, 0, 0, 0, 0, 0, 0, 0], frame);
  expect(parseImageSize(exif(1))).toEqual({ width: 1940, height: 1500 });
  expect(parseImageSize(exif(6))).toEqual({ width: 1500, height: 1940 });
});

it("gives nothing for other, cut off or damaged files", () => {
  expect(parseImageSize(bytes("<svg/>"))).toBeNull();
  expect(parseImageSize(new Uint8Array())).toBeNull();
  expect(parseImageSize(bytes([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff], "Exif"))).toBeNull();
  expect(parseImageSize(bytes([0xff, 0xd8, 0xff, 0xe1, 0, 16], "Exif", [0, 0], "II", [42, 0, 255, 255, 255, 255], frame))).toEqual({ width: 1940, height: 1500 });
});

it("keeps no space for an image whose size isn't known", () => {
  expect(imageSpace(null, 10, "70vh")).toBeUndefined();
  expect(imageSpace(200, 100, "70vh")).toEqual({ "aspect-ratio": "200 / 100", width: "min(200px, 70vh * 2)" });
});
