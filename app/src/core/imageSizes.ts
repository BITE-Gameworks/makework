// The sizes image models make pictures at (docs/ai.md, Image models).
// The square side a family of models was trained at; others are made at the same area.
const familySides: Record<string, number> = {
  sd1: 512, sd2: 768, sdxl: 1024, flux1: 1024, "sd35-large": 1024, "sd35-medium": 1024, "z-image-turbo": 1024, "minimax-h3-image": 1024,
  "z-image": 1024, "qwen-image": 1328, "qwen-image-edit": 1024, "qwen-image-21": 1328, "flux2-klein-4b": 1024, "flux2-klein-9b": 1024, chroma: 1024,
};
const defaultSide = 512;
const sizeStep = 64;
const smallestSide = 256;
const largestSide = 2048;
export const familySide = (family: string | null) => familySides[family ?? ""] ?? defaultSide;

// A size of the same shape as `w` by `h` whose area is the model's, in steps the models take.
export function generationSize(w: number, h: number, side: number): { width: number; height: number } {
  const scale = side / Math.sqrt(Math.max(1, w * h));
  const fit = (v: number) => Math.min(largestSide, Math.max(smallestSide, Math.round((v * scale) / sizeStep) * sizeStep));
  return { width: fit(w), height: fit(h) };
}
