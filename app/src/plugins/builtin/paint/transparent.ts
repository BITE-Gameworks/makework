// Generating pictures with a clear background: models that make transparent pictures themselves are asked to; others
// are asked for a flat backdrop in a color unlike the subject, which is then taken out (shape.ts).
import { withoutBackground } from "./background";

// Whether a model family makes transparent pictures itself when asked to.
export const makesTransparency = (family: string | null) => family === "qwen-image-21";

const backdrops = [
  { color: "#00ff00", name: "bright green", like: /\b(green|lime|olive|emerald|leaf|leaves|leafy|grass|plants?|trees?|frogs?|turtles?|crocodiles?|cactus|goblins?|orcs?|slimes?|dragons?|zombies?)\b/i },
  { color: "#ff00ff", name: "bright magenta", like: /\b(pink|magenta|purple|violet|fuchsia|lilac|lavender|rose|roses|flamingos?|pigs?|red)\b/i },
  { color: "#0000ff", name: "pure blue", like: /\b(blue|navy|cyan|teal|azure|water|sky|ice|denim|jeans)\b/i },
];
const hexColor = /^#[0-9a-f]{6}$/i;

export interface TransparentPlan { prompt: string; native: boolean; color: string }

// How to ask for `prompt` on a clear background; `color` picks the backdrop, else one the prompt doesn't mention.
export function transparentPlan(prompt: string, family: string | null, color = ""): TransparentPlan {
  const picked = hexColor.test(color.trim()) ? { color: color.trim().toLowerCase(), name: "flat" } : backdrops.find((b) => !b.like.test(prompt)) ?? backdrops[0]!;
  if (makesTransparency(family) && !hexColor.test(color.trim()))
    return { prompt: `This is an RGBA image with transparency. ${prompt.replace(/[.\s]+$/, "")}. The image has alpha channel and the background is transparent.`, native: true, color: picked.color };
  return {
    prompt: `${prompt}, isolated on a plain flat ${picked.name} (${picked.color}) background filling the whole picture, no shadow, no ground, no gradient`,
    native: false, color: picked.color,
  };
}

function hasClear(canvas: HTMLCanvasElement): boolean {
  const { data } = canvas.getContext("2d", { willReadFrequently: true })!.getImageData(0, 0, canvas.width, canvas.height);
  let clear = 0;
  for (let i = 3; i < data.length; i += 4) if (data[i]! < 32) clear++;
  return clear > canvas.width * canvas.height * 0.02;
}

// The result with its backdrop gone; unchanged when the model left the background clear itself.
export async function clearBackdrop(canvas: HTMLCanvasElement, pixelArt: boolean): Promise<HTMLCanvasElement> {
  if (hasClear(canvas)) return canvas;
  // The backdrop is unlike the subject, so what shows of it through the subject goes too.
  return (await withoutBackground(canvas, { method: "shape", tolerance: 16, smooth: pixelArt ? 0 : 1, grow: pixelArt ? 0 : -0.5, feather: 0, holes: true, hard: pixelArt })).canvas;
}
