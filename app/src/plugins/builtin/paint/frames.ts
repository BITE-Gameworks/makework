// A picture's layers as the frames of an animation: which layers each frame shows, and in what order they play.
import type { Layer } from "./model";

export interface FrameSettings {
  fps: number;
  // up: the bottom layer plays first.
  order: "up" | "down";
  // Plays to the last frame and back.
  pingPong: boolean;
  // Hidden layers are frames too, for drawing with the others hidden.
  hidden: boolean;
  // Other frames faintly over the picture while painting, which then shows only the frame in use.
  onion: boolean;
  onionBefore: number;
  onionAfter: number;
  onionOpacity: number;
  // Plays again from the start (and with onion skin, the last frame comes before the first).
  loop: boolean;
  // Layers in every frame (a background, an outline over all), and layers in none, by id.
  held: number[];
  left: number[];
}

export type FrameRole = "frame" | "held" | "left";
export const roleOf = (layer: Pick<Layer, "id">, s: Pick<FrameSettings, "held" | "left">): FrameRole =>
  s.held.includes(layer.id) ? "held" : s.left.includes(layer.id) ? "left" : "frame";

const used = (layer: Pick<Layer, "visible">, s: Pick<FrameSettings, "hidden">) => layer.visible || s.hidden;

// The layer each frame is made of, in playing order, without the way back. `layers` is bottom first.
export function frameLayers<L extends Pick<Layer, "id" | "visible">>(layers: L[], s: FrameSettings): L[] {
  const own = layers.filter((l) => used(l, s) && roleOf(l, s) === "frame");
  return s.order === "up" ? own : own.reverse();
}

// The frames as played once, as indexes into frameLayers: the way back leaves out both ends, so a loop doesn't
// show them twice.
export function playOrder(count: number, pingPong: boolean): number[] {
  const there = Array.from({ length: count }, (_, i) => i);
  return pingPong && count > 2 ? [...there, ...there.slice(1, -1).reverse()] : there;
}

// Whether a layer shows in the frame made of layer `frameId`.
export const showsIn = (layer: Pick<Layer, "id" | "visible">, frameId: number, s: FrameSettings): boolean =>
  layer.id === frameId || (used(layer, s) && roleOf(layer, s) === "held");

// The columns of a sprite sheet: as asked, else about as wide as it is high.
export const sheetColumns = (count: number, asked: number) => Math.min(count, asked > 0 ? asked : Math.ceil(Math.sqrt(count)));

// The frames faintly shown around frame `at` of `count`: how many frames away each is, the nearest last (so on top).
export function ghosts(at: number, count: number, s: Pick<FrameSettings, "onionBefore" | "onionAfter" | "loop">): { frame: number; away: number }[] {
  const seen = new Set([at]);
  const out: { frame: number; away: number }[] = [];
  for (let k = 1; k <= Math.max(s.onionBefore, s.onionAfter); k++)
    for (const away of [...(k <= s.onionBefore ? [-k] : []), ...(k <= s.onionAfter ? [k] : [])]) {
      const frame = s.loop ? (((at + away) % count) + count) % count : at + away;
      if (frame < 0 || frame >= count || seen.has(frame)) continue;
      seen.add(frame);
      out.unshift({ frame, away });
    }
  return out;
}
