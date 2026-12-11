// Animated WebP files from frames of RGBA pixels: each frame encoded by the browser as a still WebP (smaller and
// better looking than GIF, with real transparency), then put into one animated WebP container.
import type { AnimationFrames } from "./animatedImage";

const text = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const u24 = (v: number) => [v & 255, (v >> 8) & 255, (v >> 16) & 255];
const u32 = (v: number) => [v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255];
const textOf = (bytes: Uint8Array, at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));

function chunk(id: string, payload: Uint8Array | number[]): Uint8Array {
  const body = payload instanceof Uint8Array ? payload : Uint8Array.from(payload);
  const out = new Uint8Array(8 + body.length + (body.length & 1));
  out.set(text(id), 0);
  out.set(u32(body.length), 4);
  out.set(body, 8);
  return out;
}

const joined = (parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

// The image chunks of a still WebP (ALPH with VP8, or VP8L), whole with their headers.
export function imageChunks(file: Uint8Array): Uint8Array {
  if (textOf(file, 0) !== "RIFF" || textOf(file, 8) !== "WEBP") throw new Error("This device can't make WebP pictures: export a GIF or APNG instead.");
  const parts: Uint8Array[] = [];
  for (let at = 12; at + 8 <= file.length;) {
    const id = textOf(file, at);
    const size = file[at + 4] | (file[at + 5] << 8) | (file[at + 6] << 16) | (file[at + 7] << 24);
    const end = at + 8 + size + (size & 1);
    if (id === "ALPH" || id === "VP8 " || id === "VP8L") parts.push(file.subarray(at, Math.min(end, file.length)));
    at = end;
  }
  if (!parts.length) throw new Error("The WebP picture had no image in it.");
  return joined(parts);
}

// The animated file around frames already encoded (imageChunks of each).
export function animatedWebp(width: number, height: number, frames: Uint8Array[], delay: number, loop: boolean): Blob {
  const vp8x = chunk("VP8X", [0x12, 0, 0, 0, ...u24(width - 1), ...u24(height - 1)]);   // animation and alpha
  const anim = chunk("ANIM", [0, 0, 0, 0, ...u16(loop ? 0 : 1)]);
  const duration = Math.max(1, Math.round(delay));
  // Each frame covers the whole picture and replaces the one before (no blending, since frames have transparency).
  const anmf = frames.map((data) => chunk("ANMF", joined([Uint8Array.from([0, 0, 0, 0, 0, 0, ...u24(width - 1), ...u24(height - 1), ...u24(duration), 0x02]), data])));
  const body = joined([text("WEBP"), vp8x, anim, ...anmf]);
  return new Blob([joined([text("RIFF"), Uint8Array.from(u32(body.length)), body]) as BlobPart], { type: "image/webp" });
}

function u16(v: number) {
  return [v & 255, (v >> 8) & 255];
}

export async function encodeWebp(a: AnimationFrames, quality = 0.9): Promise<Blob> {
  const canvas = document.createElement("canvas");
  canvas.width = a.width;
  canvas.height = a.height;
  const ctx = canvas.getContext("2d")!;
  const frames: Uint8Array[] = [];
  for (const pixels of a.frames) {
    ctx.putImageData(new ImageData(new Uint8ClampedArray(pixels), a.width, a.height), 0, 0);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/webp", quality));
    if (!blob) throw new Error("The frame couldn't be drawn.");
    frames.push(imageChunks(new Uint8Array(await blob.arrayBuffer())));
  }
  return animatedWebp(a.width, a.height, frames, a.delay, a.loop);
}
