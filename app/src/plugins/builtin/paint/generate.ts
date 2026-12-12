// Making and changing pictures with an image model (docs/ai.md, through ChannelContext.ai): which part of the picture
// to work on, at what size the model works best, and how its answer goes back in. Like SwarmUI, a mask or selection
// makes the model look at that part only (with some room around it), at the model's own size.
import type { ImageProgress } from "../../../core/imageGen";
import { makeCanvas, type Region } from "./raster";

// Room around a masked part, as a share of its size, so the model sees what surrounds it.
const contextShare = 0.25;
const leastContext = 32;
// The edge of a mask fades over this many pixels, so changes blend in.
export const featherPixels = 8;
// The presence key saying which picture (its file id) a member or bot is generating or upscaling in.
export const generatingKey = "generating";
// And how much of it is done (0 to 1), when known.
export const shareKey = "generatingShare";
// Shared in steps of 5%, so it isn't sent for every step.
export const sharedStep = (p: ImageProgress | null) => (p?.share == null ? null : Math.round(p.share * 20) / 20);
export const progressText = (p: ImageProgress | null) => (p?.share == null ? "" : ` (${Math.round(p.share * 100)}%)`);

// Segment Anything looks at pictures squashed to this square and answers masks of maskSide.
export const samSide = 1024;
const samMaskSide = 256;

// Segment Anything's mask (likelihoods 0..255) as a mask canvas the size of the picture, smoothly scaled up and cut at
// even odds.
export function objectMask(likely: Uint8Array, w: number, h: number): HTMLCanvasElement {
  const small = makeCanvas(samMaskSide, samMaskSide);
  const pixels = new ImageData(samMaskSide, samMaskSide);
  for (let i = 0; i < likely.length; i++) {
    pixels.data.fill(255, i * 4, i * 4 + 3);
    pixels.data[i * 4 + 3] = likely[i]!;
  }
  small.getContext("2d")!.putImageData(pixels, 0, 0);
  const out = makeCanvas(w, h);
  const c = out.getContext("2d")!;
  c.imageSmoothingQuality = "high";
  c.drawImage(small, 0, 0, w, h);
  const big = c.getImageData(0, 0, w, h);
  for (let i = 3; i < big.data.length; i += 4) big.data[i] = big.data[i]! >= 128 ? 255 : 0;
  c.putImageData(big, 0, 0);
  return out;
}

// The part of the picture to send for a mask's bounds: with room around it, inside the picture.
export function workRegion(bounds: Region, w: number, h: number): Region {
  const pad = Math.max(leastContext, Math.round(Math.max(bounds.w, bounds.h) * contextShare));
  const x = Math.max(0, bounds.x - pad);
  const y = Math.max(0, bounds.y - pad);
  return { x, y, w: Math.min(w, bounds.x + bounds.w + pad) - x, h: Math.min(h, bounds.y + bounds.h + pad) - y };
}

// The bounds of what a mask (alpha) covers, or null when it covers nothing.
export function maskBounds(mask: HTMLCanvasElement): Region | null {
  const { width, height } = mask;
  const data = mask.getContext("2d")!.getImageData(0, 0, width, height).data;
  let x0 = width;
  let y0 = height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (!data[(y * width + x) * 4 + 3]) continue;
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

// A region of a canvas scaled to a size, as a PNG data URL.
export function regionUrl(source: CanvasImageSource, r: Region, size: { width: number; height: number }, background?: string): string {
  const out = makeCanvas(size.width, size.height);
  const c = out.getContext("2d")!;
  if (background) {
    c.fillStyle = background;
    c.fillRect(0, 0, size.width, size.height);
  }
  c.drawImage(source, r.x, r.y, r.w, r.h, 0, 0, size.width, size.height);
  return out.toDataURL("image/png");
}

// The mask as the model takes it: white where it may change, black elsewhere.
export function maskUrl(mask: HTMLCanvasElement, r: Region, size: { width: number; height: number }): string {
  const out = makeCanvas(size.width, size.height);
  const c = out.getContext("2d")!;
  c.fillStyle = "#000000";
  c.fillRect(0, 0, size.width, size.height);
  const white = makeCanvas(mask.width, mask.height);
  const w = white.getContext("2d")!;
  w.drawImage(mask, 0, 0);
  w.globalCompositeOperation = "source-in";
  w.fillStyle = "#ffffff";
  w.fillRect(0, 0, white.width, white.height);
  c.drawImage(white, r.x, r.y, r.w, r.h, 0, 0, size.width, size.height);
  return out.toDataURL("image/png");
}

export function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("The model's picture could not be read."));
    image.src = url;
  });
}

// A layer the size of the picture with the model's picture put back over `r`, kept only inside the mask (with a soft
// edge) when there is one.
export function placedResult(image: CanvasImageSource, r: Region, picture: { w: number; h: number }, mask: HTMLCanvasElement | null): HTMLCanvasElement {
  const out = makeCanvas(picture.w, picture.h);
  const c = out.getContext("2d")!;
  c.drawImage(image, r.x, r.y, r.w, r.h);
  if (mask) {
    const soft = makeCanvas(picture.w, picture.h);
    const s = soft.getContext("2d")!;
    s.filter = `blur(${featherPixels / 2}px)`;
    s.drawImage(mask, 0, 0);
    c.globalCompositeOperation = "destination-in";
    c.drawImage(soft, 0, 0);
  }
  return out;
}
