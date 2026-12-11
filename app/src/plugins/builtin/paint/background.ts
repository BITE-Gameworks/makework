// Removing a layer's background (keyout.ts): by the backdrop's color, or by the cut-out model's mask.
import { cutoutSide } from "../../../core/cutout";
import { makeCanvas } from "./raster";
import { adjustEdge, applyMask, edgeColor, keyOut, rgbOfHex, type EdgeOptions, type Rgb } from "./keyout";

export type BackgroundRemoval = (
  | { method: "auto" }
  | { method: "color"; color?: string; tolerance: number; softness: number; fromEdges: boolean }
) & { edge?: EdgeOptions };

// A copy of `source` without its background. `mask` runs the cut-out model (1024 by 1024 RGBA in, 0 to 255 out).
export async function withoutBackground(source: HTMLCanvasElement, how: BackgroundRemoval,
  mask?: (rgba: Uint8ClampedArray) => Promise<Uint8Array | null>): Promise<{ canvas: HTMLCanvasElement; color?: Rgb }> {
  const { width, height } = source;
  const out = makeCanvas(width, height);
  const c = out.getContext("2d", { willReadFrequently: true })!;
  c.drawImage(source, 0, 0);
  const pixels = c.getImageData(0, 0, width, height);
  if (how.method === "color") {
    const color = how.color ? rgbOfHex(how.color) : edgeColor(pixels);
    keyOut(pixels, { color, tolerance: how.tolerance, softness: how.softness, fromEdges: how.fromEdges });
    if (how.edge) adjustEdge(pixels, how.edge);
    c.putImageData(pixels, 0, 0);
    return { canvas: out, color };
  }
  // The model looks at the picture squashed to its side, on white where it is clear.
  const look = makeCanvas(cutoutSide, cutoutSide);
  const lc = look.getContext("2d", { willReadFrequently: true })!;
  lc.fillStyle = "#ffffff";
  lc.fillRect(0, 0, cutoutSide, cutoutSide);
  lc.imageSmoothingQuality = "high";
  lc.drawImage(source, 0, 0, cutoutSide, cutoutSide);
  const found = await mask?.(lc.getImageData(0, 0, cutoutSide, cutoutSide).data);
  if (!found) throw new Error("The cut-out model isn't downloaded on this device.");
  // The mask as alpha, stretched back to the picture's size with smoothing.
  const small = new ImageData(cutoutSide, cutoutSide);
  for (let i = 0; i < found.length; i++) small.data[i * 4 + 3] = found[i]!;
  lc.clearRect(0, 0, cutoutSide, cutoutSide);
  lc.putImageData(small, 0, 0);
  const full = makeCanvas(width, height);
  const fc = full.getContext("2d", { willReadFrequently: true })!;
  fc.imageSmoothingQuality = "high";
  fc.drawImage(look, 0, 0, width, height);
  applyMask(pixels, fc.getImageData(0, 0, width, height).data, 4);
  if (how.edge) adjustEdge(pixels, how.edge);
  c.putImageData(pixels, 0, 0);
  return { canvas: out };
}
