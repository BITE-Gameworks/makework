// The size of an image from the first bytes of its file, so its space can be kept before it loads.
import { createEffect, createSignal } from "solid-js";
import { isLocal, refHash } from "./content";
import { readRange } from "./stream";

export interface ImageSize {
  width: number;
  height: number;
}

// Enough for the headers of nearly every file; a JPEG with a large embedded profile or preview may need more.
const headBytes = 256 * 1024;

export function parseImageSize(bytes: Uint8Array): ImageSize | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const text = (at: number, length: number) => String.fromCharCode(...bytes.subarray(at, at + length));
  const sized = (width: number, height: number) => (width > 0 && height > 0 ? { width, height } : null);
  if (bytes.length >= 24 && view.getUint32(0) === 0x89504e47) return sized(view.getUint32(16), view.getUint32(20));
  if (bytes.length >= 10 && text(0, 4) === "GIF8") return sized(view.getUint16(6, true), view.getUint16(8, true));
  if (bytes.length >= 30 && text(0, 4) === "RIFF" && text(8, 4) === "WEBP") {
    const kind = text(12, 4);
    const uint24 = (at: number) => view.getUint16(at, true) | (bytes[at + 2]! << 16);
    if (kind === "VP8X") return sized(uint24(24) + 1, uint24(27) + 1);
    if (kind === "VP8 ") return sized(view.getUint16(26, true) & 0x3fff, view.getUint16(28, true) & 0x3fff);
    if (kind === "VP8L") {
      const bits = view.getUint32(21, true);
      return sized((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
    }
    return null;
  }
  if (bytes.length >= 4 && view.getUint16(0) === 0xffd8) return jpegSize(bytes, view);
  return null;
}

function jpegSize(bytes: Uint8Array, view: DataView): ImageSize | null {
  let turned = false;
  for (let at = 2; at + 9 <= bytes.length;) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1]!;
    if (marker === 0xff) {
      at++;
      continue;
    }
    // Start of frame, all kinds but the tables that share its range (DHT, JPG, DAC).
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      const height = view.getUint16(at + 5);
      const width = view.getUint16(at + 7);
      if (!width || !height) return null;
      return turned ? { width: height, height: width } : { width, height };
    }
    const length = view.getUint16(at + 2);
    if (marker === 0xe1) turned ||= exifTurned(view, at + 4, Math.min(bytes.length, at + 2 + length));
    at += 2 + length;
  }
  return null;
}

// Whether the photo's orientation tag swaps its sides (5 to 8), which browsers follow when they show it.
function exifTurned(view: DataView, start: number, end: number): boolean {
  if (end - start < 14 || view.getUint32(start) !== 0x45786966) return false;
  const tiff = start + 6;
  const little = view.getUint16(tiff) === 0x4949;
  const directory = tiff + view.getUint32(tiff + 4, little);
  if (directory + 2 > end) return false;
  const count = view.getUint16(directory, little);
  for (let i = 0; i < count; i++) {
    const entry = directory + 2 + i * 12;
    if (entry + 12 > end) return false;
    if (view.getUint16(entry, little) === 0x0112) return view.getUint16(entry + 8, little) >= 5;
  }
  return false;
}

const sizes = new Map<string, ImageSize | null>();

// The size of stored content on screen (reactive): undefined until its first bytes are read, null when they don't tell.
// Call it where Solid cleans up (a component, a root).
export function storedImageSize(url: string): () => ImageSize | null | undefined {
  const hash = refHash(url);
  if (!hash) return () => null;
  const [size, setSize] = createSignal(sizes.get(hash));
  createEffect(() => {
    if (size() !== undefined || !isLocal(url)) return;
    void readRange(hash, 0, headBytes).then((bytes) => (bytes ? parseImageSize(bytes) : null)).catch(() => null).then((found) => {
      sizes.set(hash, found);
      setSize(found);
    });
  });
  return size;
}

// The style that gives an image its shown size before it has loaded, at most `maxHeight` tall (a CSS length) and, with
// `max-width: 100%` and `height: auto` in its class, as wide as its box. `width` and `height` attributes alone don't:
// with `width: auto` an image that hasn't loaded takes no space.
export function imageSpace(width: number | null | undefined, height: number | null | undefined, maxHeight: string): Record<string, string> | undefined {
  if (!width || !height) return undefined;
  return { "aspect-ratio": `${width} / ${height}`, width: `min(${width}px, ${maxHeight} * ${width / height})` };
}
