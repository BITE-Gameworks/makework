// How a photo goes into a box of another size (paint's picture, a design frame).
export type PhotoFit = "contain" | "cover" | "stretch" | "original";

export const photoFits = [
  { value: "contain" as const, label: "Fit inside", detail: "All of the photo, centered" },
  { value: "cover" as const, label: "Fill", detail: "Covers the box, cropping the photo" },
  { value: "stretch" as const, label: "Stretch", detail: "Covers the box, out of proportion" },
  { value: "original" as const, label: "Original size", detail: "Centered, unscaled" },
];

// Where a photo of iw by ih goes in a w by h box, from its top left corner.
export function photoBox(fit: PhotoFit, w: number, h: number, iw: number, ih: number) {
  if (fit === "stretch") return { x: 0, y: 0, w, h };
  const scale = fit === "contain" ? Math.min(w / iw, h / ih) : fit === "cover" ? Math.max(w / iw, h / ih) : 1;
  const bw = Math.max(1, Math.round(iw * scale));
  const bh = Math.max(1, Math.round(ih * scale));
  return { x: Math.round((w - bw) / 2), y: Math.round((h - bh) / 2), w: bw, h: bh };
}
