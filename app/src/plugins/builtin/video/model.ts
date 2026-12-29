import { parseCredits, type Credit } from "../../../core/credits";
import type { Row } from "../../../api/types";
import { parseEffects } from "../media/audioEffects";
import type { MixMaster, MixRegion, MixTrack } from "../media/audioEngine";
import type { EffectSetting } from "../media/effectSettings";
import { integrate, near, sample, type Key, type SettingKeys } from "../media/keyframes";
import type { FileLink } from "../media/sources";

export const tables = {
  clips: "makework_video_clips",
  timelines: "makework_video_timelines",
  tracks: "makework_video_tracks",
  regions: "makework_video_regions",
  sources: "makework_video_sources",
  settings: "makework_video_settings",
  renders: "makework_video_renders",
} as const;

export type ClipKind = "video" | "image" | "audio" | "timeline" | "cameras";
// One recording of a scene filmed by several cameras; `offset` is when it starts, in the clip's seconds.
export interface Camera { clipId: number; offset: number }
// What a clip was made from: generated from a prompt (`take`), a timeline used as a clip, or several cameras.
export interface Made { prompt?: string; model?: string; take?: string; credits?: Credit[]; timelineId?: number; cameras?: Camera[] }
export interface Clip {
  id: number; name: string; kind: ClipKind; url: string;
  // A small copy to edit with, so the original is only fetched for export.
  previewUrl: string;
  mime: string; size: number; duration: number; width: number; height: number; fps: number; hasSound: boolean;
  link: FileLink | null; made: Made;
}
// Who and what a clip is credited to. One a model made says so without anyone writing it down.
export const clipCredits = ({ made }: Pick<Clip, "made">): Credit[] =>
  (made.credits ? parseCredits(made.credits) : made.model ? [{ made: `Made with ${made.model}` }] : []);
// The same to keep with work made of it: named, and with the file it is from.
export function creditsWithLinks(clip: Clip): Credit[] {
  if (clip.kind === "timeline" || clip.kind === "cameras") return [];
  const from = clip.link ? { link: { channelId: clip.link.channelId, itemId: clip.link.itemId } } : {};
  const credits = clipCredits(clip);
  return credits.length ? credits.map((c) => ({ title: clip.name, ...c, ...(c.link ? {} : from) })) : [{ title: clip.name, ...from }];
}
export interface Timeline extends MixMaster { id: number; name: string; width: number; height: number; fps: number; background: string; bpm: number }
export interface Track extends MixTrack { timelineId: number; name: string; position: number; color: string; hidden: boolean }

// `lightCopies`: large videos get a small copy to edit with, and members fetch only that.
export interface Settings { id: number; lightCopies: boolean }

export const transitions = {
  dissolve: "Dissolve", black: "Dip to black", white: "Dip to white", "wipe-right": "Wipe right", "wipe-left": "Wipe left", "wipe-down": "Wipe down", "wipe-up": "Wipe up",
  "push-left": "Push left", "push-right": "Push right", "slide-left": "Slide in from the right", "slide-up": "Slide in from below", iris: "Iris", zoom: "Zoom", blur: "Blur",
} as const;
export type TransitionType = keyof typeof transitions;

export interface Title {
  text: string; font: string; size: number; weight: number; italic: boolean; color: string; align: "left" | "center" | "right";
  outline: number; outlineColor: string; shadow: number; box: number; boxColor: string; lineHeight: number;
  // The width lines wrap at, as a share of the picture.
  width: number;
  // Goes into subtitle files.
  caption: boolean;
}
// In shares of the clip's own picture, so it stays on what it covers when the clip moves.
export interface Mask { shape: "rect" | "ellipse"; x: number; y: number; w: number; h: number; angle: number; feather: number; invert: boolean }
// An effect on the picture, whose settings may change over time.
export interface LookEffect extends EffectSetting { keys?: SettingKeys }

// How a region's picture is shown. Places are pixels of the timeline, from its middle.
export interface Look {
  x: number; y: number; scale: number; angle: number; opacity: number; flipX: boolean; flipY: boolean;
  fit: "fit" | "fill" | "none";
  cropLeft: number; cropRight: number; cropTop: number; cropBottom: number;
  blend: string;
  // Multiplies the region's rate, over time when it has keys.
  speed: number;
  reverse: boolean;
  camera: number;
  effects: LookEffect[];
  lut: { url: string; name: string; amount: number } | null;
  mask: Mask | null;
  title: Title | null;
  transition: { type: TransitionType; length: number } | null;
  // Values that change over time, by name: a number above, or "mask.x".
  keys: Record<string, Key[]>;
}
export type RegionKind = "clip" | "title" | "adjust";
export interface Region extends MixRegion {
  timelineId: number; kind: RegionKind; look: Look;
  // Movement that cancels a shaky camera: x, y, angle and scale for each frame, from the clip's second `from` on.
  steady: Steady | null;
}
export interface Steady { from: number; fps: number; width: number; zoom: number; moves: number[] }

export const plainLook: Look = {
  x: 0, y: 0, scale: 1, angle: 0, opacity: 1, flipX: false, flipY: false, fit: "fit", cropLeft: 0, cropRight: 0, cropTop: 0, cropBottom: 0,
  blend: "normal", speed: 1, reverse: false, camera: 0, effects: [], lut: null, mask: null, title: null, transition: null, keys: {},
};
export const plainTitle: Title = {
  text: "Title", font: "sans-serif", size: 90, weight: 700, italic: false, color: "#ffffff", align: "center", outline: 0, outlineColor: "#000000",
  shadow: 0.4, box: 0, boxColor: "#000000", lineHeight: 1.2, width: 0.85, caption: false,
};
export const titleStyles: { label: string; look(height: number): { title: Partial<Title>; y: number; x?: number } }[] = [
  { label: "Title", look: (h) => ({ title: { size: h / 12 }, y: 0 }) },
  { label: "Lower third", look: (h) => ({ title: { text: "Name\nWhat they do", size: h / 24, align: "left", box: 0.6, shadow: 0, width: 0.8 }, y: h * 0.33 }) },
  { label: "Subtitle", look: (h) => ({ title: { text: "Subtitle", size: h / 22, weight: 600, outline: 0.12, shadow: 0, caption: true }, y: h * 0.4 }) },
  { label: "Credits", look: (h) => ({ title: { text: "Made by\nEveryone", size: h / 20, weight: 500 }, y: 0 }) },
];
export const plainMask: Mask = { shape: "ellipse", x: 0.5, y: 0.5, w: 0.4, h: 0.4, angle: 0, feather: 0.1, invert: false };

// The look with the values its keys give at a time.
export function lookAt(look: Look, u: number): Look {
  const names = Object.keys(look.keys).filter((name) => look.keys[name]!.length);
  if (!names.length) return look;
  const out = { ...look, mask: look.mask && { ...look.mask } };
  for (const name of names) {
    const value = sample(look.keys[name]!, u)!;
    if (!name.startsWith("mask.")) (out as unknown as Record<string, number>)[name] = value;
    else if (out.mask) (out.mask as unknown as Record<string, number>)[name.slice(5)] = value;
  }
  return out;
}

// Seconds since the clip's start at the region's speed: the time keys are kept in, which cutting and trimming leave alone.
export const localTime = (r: Pick<Region, "start" | "offset" | "rate">, t: number) => r.offset / r.rate + t - r.start;
export const timeOfLocal = (r: Pick<Region, "start" | "offset" | "rate">, u: number) => u - r.offset / r.rate + r.start;
// The clip's second shown at a local time.
export function sourceTime(r: Pick<Region, "rate" | "look">, u: number, duration: number): number {
  const keys = r.look.keys.speed;
  const passed = r.rate * (keys?.length ? integrate(keys, u) : u * r.look.speed);
  return r.look.reverse ? duration - passed : passed;
}
// Whether its sound can play straight from the clip.
export const plainSpeed = (look: Look) => !look.reverse && look.speed === 1 && !look.keys.speed?.length;

// Every time a region has a key at, in order.
export function keyTimes(look: Look): number[] {
  const all = [...Object.values(look.keys), ...look.effects.flatMap((e) => Object.values(e.keys ?? {}))].flatMap((keys) => keys.map((k) => k.t));
  return all.sort((a, b) => a - b).filter((t, i, list) => !i || !near(t, list[i - 1]!));
}
// The look with every key changed the same way, such as moved or removed.
export function withKeys(look: Look, change: (keys: Key<number | string>[]) => Key<number | string>[]): Look {
  const each = (keys: SettingKeys) => Object.fromEntries(Object.entries(keys).map(([name, list]) => [name, change(list)] as const).filter(([, list]) => list.length));
  return { ...look, keys: each(look.keys) as Look["keys"], effects: look.effects.map((e) => (e.keys ? { ...e, keys: each(e.keys) } : e)) };
}

// Whether a region is still on its way to its place, in a transition that moves it.
export function movingIn(r: Region, time: number): boolean {
  const { transition } = r.look;
  return !!transition && /^(?:push|slide|zoom)/.test(transition.type) && time < r.start + transition.length;
}

// The region before this one that it cuts from, for a transition between the two.
export const regionBefore = <R extends Region>(regions: readonly R[], r: R) =>
  regions.find((other) => other.trackId === r.trackId && other.id !== r.id && other.kind !== "adjust" && Math.abs(other.start + other.length - r.start) < 0.02);

const num = (v: unknown, fallback: number) => (v !== null && v !== "" && Number.isFinite(Number(v)) ? Number(v) : fallback);
function json<T>(value: unknown, fallback: T): T {
  if (typeof value !== "string" || !value) return (value as T) ?? fallback;
  try { return (JSON.parse(value) as T) ?? fallback; } catch { return fallback; }
}

export const toClip = (r: Row): Clip => ({
  id: r.id, name: String(r.name ?? ""), kind: String(r.kind ?? "video") as ClipKind, url: String(r.url ?? ""), previewUrl: String(r.preview_url ?? ""),
  mime: String(r.mime ?? ""), size: num(r.size, 0), duration: num(r.duration, 0), width: num(r.width, 0), height: num(r.height, 0), fps: num(r.fps, 0),
  hasSound: r.has_sound === true, made: json<Made>(r.made, {}),
  link: num(r.link_item, 0) ? { channelId: num(r.link_channel, 0), itemId: num(r.link_item, 0), locked: r.link_locked === true } : null,
});
export const toSettings = (r: Row): Settings => ({ id: r.id, lightCopies: r.light_copies !== false });
export const toTimeline = (r: Row): Timeline => ({
  id: r.id, name: String(r.name ?? "Timeline"), width: num(r.width, 1920), height: num(r.height, 1080), fps: num(r.fps, 30), background: String(r.background || "#000000"),
  bpm: num(r.bpm, 120), gain: num(r.gain, 1), effects: parseEffects(r.effects),
});
export const toTrack = (r: Row): Track => ({
  id: r.id, timelineId: num(r.timeline_id, 0), name: String(r.name ?? "Track"), position: num(r.position, 0), gain: num(r.gain, 1), pan: num(r.pan, 0),
  mute: !!num(r.mute, 0), solo: !!num(r.solo, 0), mono: !!num(r.mono, 0), hidden: !!num(r.hidden, 0), color: String(r.color ?? ""), effects: parseEffects(r.effects),
});
// Each with objects of its own: the store changes them in place.
export const toLook = (value: unknown): Look => ({ ...structuredClone(plainLook), ...json<Partial<Look>>(value, {}) });
export const toRegion = (r: Row): Region => ({
  id: r.id, timelineId: num(r.timeline_id, 0), trackId: num(r.track_id, 0), clipId: num(r.clip_id, 0), kind: String(r.kind || "clip") as RegionKind,
  start: num(r.start, 0), offset: num(r.offset, 0), length: num(r.length, 1), gain: num(r.gain, 1), fadeIn: num(r.fade_in, 0), fadeOut: num(r.fade_out, 0),
  rate: num(r.rate, 1), effects: parseEffects(r.effects),
  // A title has the size its text is written in.
  look: r.kind === "title" ? { ...toLook(r.look), fit: "none" } : toLook(r.look), steady: json<Steady | null>(r.steady, null),
});

type Columns = Record<string, string | number | boolean | null>;
// Fields as their columns: `names` for those called something else, values that aren't plain as JSON.
function columnsOf(values: object, names: Record<string, string> = {}): Columns {
  const out: Columns = {};
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined || key === "id") continue;
    out[names[key] ?? key] = value !== null && typeof value === "object" ? JSON.stringify(value) : (value as string | number | boolean | null);
  }
  return out;
}
export function clipColumns({ link, ...clip }: Partial<Clip>): Columns {
  return {
    ...columnsOf(clip, { previewUrl: "preview_url", hasSound: "has_sound" }),
    ...(link === undefined ? {} : { link_channel: link?.channelId ?? null, link_item: link?.itemId ?? null, link_locked: link?.locked ?? false }),
  };
}
export const timelineColumns = (t: Partial<Timeline>) => columnsOf(t);
export function trackColumns(t: Partial<Track>): Columns {
  const flags = Object.fromEntries((["mute", "solo", "mono", "hidden"] as const).filter((k) => t[k] !== undefined).map((k) => [k, t[k] ? 1 : 0]));
  return { ...columnsOf(t, { timelineId: "timeline_id" }), ...flags };
}
// Only what differs from a plain look is kept.
export const lookJson = (look: Look) =>
  JSON.stringify(Object.fromEntries(Object.entries(look).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(plainLook[key as keyof Look]))));
export function regionColumns({ look, ...r }: Partial<Region>): Columns {
  return {
    ...columnsOf(r, { timelineId: "timeline_id", trackId: "track_id", clipId: "clip_id", fadeIn: "fade_in", fadeOut: "fade_out" }),
    ...(look ? { look: lookJson(look) } : {}),
  };
}

export const clipDrag = "application/x-makework-video-clip";
const extension = (kind: "video" | "image" | "audio") =>
  ({ video: /\.(mp4|m4v|mov|webm|mkv|avi|mpe?g|ts|mts)$/i, image: /\.(png|jpe?g|webp|gif|avif|bmp|svg)$/i, audio: /\.(wav|mp3|ogg|oga|flac|m4a|aac|opus)$/i })[kind];
// What kind of clip a file makes, null when it makes none.
export function kindOfFile({ name, mime }: { name: string; mime: string }): "video" | "image" | "audio" | null {
  return (["video", "image", "audio"] as const).find((kind) => mime.startsWith(`${kind}/`)) ?? (["video", "image", "audio"] as const).find((kind) => extension(kind).test(name)) ?? null;
}
export const clipIcon: Record<ClipKind, string> = { video: "channel-video", image: "image", audio: "volume", timeline: "columns", cameras: "camera" };
