// A drawn character taken apart by an AI Node (docs/ai.md, Layers), as canvases of the picture's size, back to front.
import type { PictureLayers } from "../../../core/imageGen";
import { loadImage } from "../canvas/loadImage";
import { makeCanvas } from "./raster";

const words: Record<string, string> = { eyewhite: "eye white", irides: "iris", eyelash: "eyelashes", hairf: "front hair", hairb: "back hair", handwear: "arms and hands", topwear: "top", bottomwear: "bottom", legwear: "legs", footwear: "feet" };
const sides: Record<string, string> = { l: "left", r: "right" };

// "eyelash-r" is "Right eyelashes".
export function layerName(tag: string): string {
  const [, part, side] = /^(.*?)(?:-([lr]))?$/.exec(tag)!;
  const name = [side && sides[side], words[part!] ?? part].filter(Boolean).join(" ");
  return name.charAt(0).toUpperCase() + name.slice(1);
}

export const splitCredits = [{ made: "Taken apart with See-through" }];

export async function layerCanvases(split: PictureLayers, w: number, h: number): Promise<{ name: string; pixels: HTMLCanvasElement }[]> {
  const [sx, sy] = [w / split.width, h / split.height];
  return Promise.all(split.layers.map(async (l) => {
    const pixels = makeCanvas(w, h);
    const c = pixels.getContext("2d")!;
    c.imageSmoothingQuality = "high";
    c.drawImage(await loadImage(l.image), l.x * sx, l.y * sy, l.width * sx, l.height * sy);
    return { name: layerName(l.name), pixels };
  }));
}
