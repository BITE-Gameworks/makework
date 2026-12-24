// Changes to a region's look, whether its values are fixed or keyed.
import type { EffectValues } from "../../types";
import type { KeyState } from "../media/EffectFields";
import { integrate, keyAt, sample, withKeyAt, withoutKeyAt, type Key } from "../media/keyframes";
import type { TimelineEdit } from "../media/regions";
import { fitScale, type Project } from "./compositor";
import { keyTimes, lookAt, plainLook, withKeys, type Clip, type LookEffect, type Look, type Mask, type Region, type Timeline } from "./model";
import { titleSize } from "./title";

type Numbers = Record<string, number>;

export function fixedValue(look: Look, name: string): number {
  return name.startsWith("mask.") ? (look.mask as unknown as Numbers | null)?.[name.slice(5)] ?? 0 : (look as unknown as Numbers)[name]!;
}
export const valueAt = (look: Look, name: string, u: number) => fixedValue(lookAt(look, u), name);

// The look with a value set: as a key at `u` when it changes over time, else for the whole region.
export function withValue(look: Look, name: string, value: number, u: number): Look {
  const keys = look.keys[name];
  if (keys?.length) return { ...look, keys: { ...look.keys, [name]: withKeyAt(keys, u, value) } };
  if (name.startsWith("mask.")) return look.mask ? { ...look, mask: { ...look.mask, [name.slice(5)]: value } as Mask } : look;
  return { ...look, [name]: value };
}

const stateOf = (keys: readonly Key<number | string>[] | undefined, u: number): KeyState => (!keys?.length ? "none" : keyAt(keys, u) ? "here" : "some");
export const keyState = (look: Look, name: string, u: number) => stateOf(look.keys[name], u);

// Sets a key at `u`, or removes the one there. The last one removed leaves its value for the whole region.
export function toggleKey(look: Look, name: string, u: number): Look {
  const keys = look.keys[name] ?? [];
  if (!keyAt(keys, u)) return { ...look, keys: { ...look.keys, [name]: withKeyAt(keys, u, valueAt(look, name, u)) } };
  const { [name]: _, ...others } = look.keys;
  const left = withoutKeyAt(keys, u);
  return left.length ? { ...look, keys: { ...others, [name]: left } } : withValue({ ...look, keys: others }, name, sample(keys, u)!, u);
}

export const effectKeyState = (effect: LookEffect, name: string, u: number) => stateOf(effect.keys?.[name], u);
export function toggleEffectKey(effect: LookEffect, name: string, u: number, now: number | string): LookEffect {
  const { [name]: keys = [], ...others } = effect.keys ?? {};
  const next = keyAt(keys, u) ? withoutKeyAt(keys, u) : withKeyAt(keys, u, now);
  return { ...effect, values: { ...effect.values, [name]: now }, keys: next.length ? { ...others, [name]: next } : others };
}
// An effect with its settings changed: the ones that change over time get a key at `u`.
export function withEffectValues(effect: LookEffect, values: EffectValues, u: number): LookEffect {
  const keys = { ...effect.keys };
  for (const [name, list] of Object.entries(keys)) if (values[name] !== undefined && values[name] !== sample(list, u)) keys[name] = withKeyAt(list, u, values[name]!);
  return { ...effect, values, keys };
}

// Keys are kept in time at the region's rate, so they stay on what they were set on when that changes.
export function atRate(r: Pick<Region, "rate" | "look">, rate: number): Look {
  const factor = r.rate / rate;
  return keyTimes(r.look).length ? withKeys(r.look, (keys) => keys.map((k) => ({ ...k, t: k.t * factor }))) : r.look;
}

// How long a region's clip is at the speed it plays: Infinity while unknown, null for a still one.
export function clipLength(r: Region, clip: Clip | undefined): number | null {
  if (r.kind !== "clip" || clip?.kind === "image") return null;
  if (!clip?.duration) return Infinity;
  const keys = r.look.keys.speed;
  if (!keys?.length) return clip.duration / Math.max(0.01, r.look.speed);
  const passed = (u: number) => r.rate * integrate(keys, u);
  let [low, high] = [0, 1];
  while (passed(high) < clip.duration && high < 36_000) high *= 2;
  for (let i = 0; i < 40; i++) {
    const middle = (low + high) / 2;
    if (passed(middle) < clip.duration) low = middle;
    else high = middle;
  }
  return high * r.rate;
}

// Cuts regions at a time and changes the look of what comes after: switching cameras.
export function cutTo(regions: Region[], at: number, change: (look: Look) => Look): TimelineEdit<Region> {
  const changes: NonNullable<TimelineEdit<Region>["changes"]> = [];
  const added: NonNullable<TimelineEdit<Region>["added"]> = [];
  for (const r of regions) {
    if (at <= r.start + 0.005) changes.push({ id: r.id, values: { look: change(r.look) } });
    else if (at < r.start + r.length) {
      const { id, ...rest } = r;
      const first = at - r.start;
      changes.push({ id, values: { length: first, fadeOut: 0 } });
      added.push({ ...rest, start: at, offset: r.offset + first * r.rate, length: r.length - first, fadeIn: 0, look: { ...change(r.look), transition: null } });
    }
  }
  return { changes, added };
}

// The size of what a region shows before it is placed, null for sound.
export function naturalSize(project: Project, r: Region, timeline: Timeline): { w: number; h: number } | null {
  if (r.kind === "title") return r.look.title && titleSize(r.look.title, timeline);
  if (r.kind === "adjust") return { w: timeline.width, h: timeline.height };
  const clip = project.clip(r.clipId);
  const shown = clip?.kind === "cameras" ? project.clip((clip.made.cameras?.[r.look.camera] ?? clip.made.cameras?.[0])?.clipId ?? 0) : clip;
  return shown && shown.kind !== "audio" && shown.width ? { w: shown.width, h: shown.height } : null;
}

// Where a point of a region's picture, in shares of it, is on the timeline's.
export function pointOnTimeline(look: Look, natural: { w: number; h: number }, timeline: Timeline, p: { x: number; y: number }) {
  const size = fitScale(look, natural, timeline) * look.scale;
  const x = (p.x - 0.5) * natural.w * size * (look.flipX ? -1 : 1);
  const y = (p.y - 0.5) * natural.h * size * (look.flipY ? -1 : 1);
  const angle = (look.angle * Math.PI) / 180;
  return { x: look.x + x * Math.cos(angle) - y * Math.sin(angle), y: look.y + x * Math.sin(angle) + y * Math.cos(angle) };
}

// Whether a timeline is in another, itself included.
export function isInside(project: Project, timelineId: number, of: number, depth = 0): boolean {
  if (timelineId === of) return true;
  return depth < 8 && project.regionsOf(of).some((r) => {
    const inner = r.kind === "clip" ? project.clip(r.clipId)?.made.timelineId : undefined;
    return inner !== undefined && isInside(project, timelineId, inner, depth + 1);
  });
}

// Everything a timeline's picture depends on, as text that changes when it does.
export function signature(project: Project, timelineId: number, depth = 0): string {
  const regions = project.regionsOf(timelineId);
  const clips = [...new Set(regions.filter((r) => r.kind === "clip").map((r) => r.clipId))].flatMap((id) => project.clip(id) ?? []);
  const cameras = clips.flatMap((c) => c.made.cameras?.flatMap((camera) => project.clip(camera.clipId) ?? []) ?? []);
  const inner = depth < 4 ? clips.flatMap((c) => (c.made.timelineId ? [signature(project, c.made.timelineId, depth + 1)] : [])) : [];
  const { width, height, fps, background } = project.timeline(timelineId) ?? {};
  return JSON.stringify([width, height, fps, background, project.tracksOf(timelineId).map((t) => [t.id, t.hidden]), regions,
    [...clips, ...cameras].map((c) => [c.id, c.url, c.previewUrl, c.duration, c.made]), inner]);
}

// Everything a look has besides where the region itself is, to paste on others.
export const pastedLook = (from: Look, onto: Look): Look => ({ ...plainLook, ...from, title: onto.title, camera: onto.camera, transition: onto.transition, reverse: onto.reverse, speed: onto.speed,
  keys: { ...Object.fromEntries(Object.entries(from.keys).filter(([name]) => name !== "speed")), ...(onto.keys.speed ? { speed: onto.keys.speed } : {}) } });
