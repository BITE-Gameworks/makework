// Pictures at the sizes a video model takes, and the shapes and lengths offered.
import { makeCanvas } from "../canvas/makeCanvas";

export const videoShapes = ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] as const;
export const referenceSide = 1024;
export const mostContinuedSeconds = 60;

// The middle of a picture at a size, filled whole.
export function fitted(source: HTMLCanvasElement, width: number, height: number, type = "image/png"): string {
  const out = makeCanvas(width, height);
  const c = out.getContext("2d")!;
  c.fillStyle = "#ffffff"; /* lint-allow: clear parts are white to the model */
  c.fillRect(0, 0, width, height);
  c.imageSmoothingQuality = "high";
  const scale = Math.max(width / source.width, height / source.height);
  const [w, h] = [source.width * scale, source.height * scale];
  c.drawImage(source, (width - w) / 2, (height - h) / 2, w, h);
  return out.toDataURL(type, 0.9);
}
export function within(source: HTMLCanvasElement, side: number, type = "image/png"): string {
  const scale = Math.min(1, side / Math.max(source.width, source.height));
  return fitted(source, Math.max(1, Math.round(source.width * scale)), Math.max(1, Math.round(source.height * scale)), type);
}
