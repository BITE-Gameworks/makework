// Where an image model runs on several graphics cards (docs/ai.md, Several graphics cards), as stable-diffusion.cpp's
// `--backend`: the text encoders on the second card, so both stay loaded, or the model itself over all of them when
// it is too large for one. Left alone, stable-diffusion.cpp uses one card.
import { matchCards, type Gpu } from "./hardware";

const gib = 1024 ** 3;
// stable-diffusion.cpp keeps this much of each card free for its work when it splits a model over them.
const splitReserve = 2 * gib;
// A second card runs text encoders that don't fit there whole by loading them in pieces; with less than this share of
// them on it, that takes longer than swapping them on the first card.
const leastEncoderShare = 0.5;
const encoderWork = 1 * gib;

// A card by the name stable-diffusion.cpp gives it ("Vulkan0").
export interface ImageCard { name: string; free: number; gpu: Gpu }
// The bytes a model's parts take: its text encoders, the model with its VAE, and working memory beside those.
// `fp8`: the model's own file, when its weights are FP8.
export interface ImageNeed { text: number; picture: number; work: number; fp8?: number }

// The cards in sd-server's `--list-devices` output ("Vulkan0<TAB>NVIDIA GeForce RTX 3090"), with what each has free by
// the system, as the list doesn't say.
export function imageCards(listed: string, gpus: Gpu[]): ImageCard[] {
  const devices = listed.split("\n").map((line) => line.trim().split("\t")).filter(([name, label]) => name && label && !/^CPU/i.test(name))
    .map(([name, label]) => ({ name: name!, label: label! }));
  return matchCards(devices, gpus).flatMap((gpu, i) => (gpu ? [{ name: devices[i]!.name, free: gpu.free ?? gpu.memory, gpu }] : []));
}

// The memory a model split over cards can use.
export const splitMemory = (free: number[]) => free.reduce((sum, f) => sum + Math.max(0, f - splitReserve), 0);

// How the owner wants several cards used. "jobs": each makes its own picture or video. "parts": one job at a time, its
// text encoder on another card than the model when it fits there whole. "one": one job at a time, on one card while it
// fits. `first`: the id of the card to take while a model fits on it, instead of the one with the most free memory.
export const cardModes = ["jobs", "parts", "one"] as const;
export type CardMode = (typeof cardModes)[number];
export interface CardChoice { mode?: CardMode; first?: string }

// The `--backend` for a model, or null to leave it to stable-diffusion.cpp: one card, a model that fits whole on the
// largest, or one too large for all of them together (which it runs in pieces from memory, on one card only). With
// cards turned off or a choice made, one card is named, else it could pick another. `need`: null for work that is no model's.
export function placeImage(cards: ImageCard[], need: ImageNeed | null, { mode = "one", first }: CardChoice = {}): string | null {
  const on = cards.filter((c) => !c.gpu.off).toSorted((a, b) => b.free - a.free);
  if (!on.length) return cards.length ? "cpu" : null;
  const wanted = on.find((c) => c.gpu.id === first);
  const whole = need ? need.text + need.picture + need.work : 0;
  const apart = (main: ImageCard) => {
    const other = on.find((c) => c !== main);
    return mode === "parts" && need?.text && other && need.picture + need.work <= main.free && need.text + encoderWork <= other.free
      ? `diffusion=${main.name},vae=${main.name},te=${other.name}` : null;
  };
  if (wanted && apart(wanted)) return apart(wanted);
  if (wanted && whole <= wanted.free) return on.length > 1 || cards.length > 1 ? wanted.name : null;
  const [main, second] = on as [ImageCard, ImageCard?];
  const parts = apart(main);
  if (parts) return parts;
  const one = on.length < cards.length || (second && (mode !== "one" || wanted)) ? main.name : null;
  if (!need || !second || need.text + need.picture + need.work <= main.free) return one;
  if (need.picture + need.work <= main.free)
    return second.free - encoderWork >= need.text * leastEncoderShare ? `diffusion=${main.name},vae=${main.name},te=${second.name}` : one;
  const sharing = on.filter((c) => c.free > splitReserve);
  if (sharing.length < 2 || need.picture > splitMemory(sharing.map((c) => c.free))) return one;
  return `diffusion=${sharing.map((c) => c.name).join("&")},vae=${main.name},te=${main.name}`;
}

// The need of an FP8 model run as 16-bit, twice its size, or null when it isn't FP8 or doesn't fit on one card so.
export function widenedNeed(cards: ImageCard[], need: ImageNeed | null): ImageNeed | null {
  if (!need?.fp8) return null;
  const free = Math.max(0, ...cards.filter((c) => !c.gpu.off).map((c) => c.free));
  const wide = { text: need.text, picture: need.picture + need.fp8, work: need.work };
  return wide.text + wide.picture + wide.work <= free ? wide : null;
}

// What a model placed so should take on each card, by the card's id, and which part of it is there when it's not all.
export function imageUse(cards: ImageCard[], placement: string | null, need: ImageNeed): { estimate: Record<string, number>; note: Record<string, string> } {
  const on = cards.filter((c) => !c.gpu.off).toSorted((a, b) => b.free - a.free);
  const estimate: Record<string, number> = {};
  const note: Record<string, string> = {};
  if (placement === "cpu" || !on.length) return { estimate, note };
  const alone = placement && !placement.includes("=") ? [placement] : undefined;
  const named = (part: string) => new RegExp(`(?:^|,)${part}=([^,]+)`).exec(placement ?? "")?.[1]?.split("&") ?? alone;
  const add = (names: string[], bytes: number) => {
    const holding = names.length ? on.filter((c) => names.includes(c.name)) : on.slice(0, 1);
    const all = holding.reduce((sum, c) => sum + c.free, 0) || 1;
    for (const c of holding) estimate[c.gpu.id!] = (estimate[c.gpu.id!] ?? 0) + bytes * (c.free / all);
  };
  const [diffusion, encoder] = [named("diffusion") ?? [], named("te") ?? []];
  add(diffusion, need.picture);
  add(encoder, need.text);
  for (const c of on) if (encoder.includes(c.name) && !diffusion.includes(c.name)) note[c.gpu.id!] = "text encoder";
  return { estimate, note };
}
