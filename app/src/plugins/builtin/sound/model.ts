import type { Row } from "../../../api/types";
import { parseEffects, type Effect } from "./effects";

export const tables = {
  clips: "makework_sound_clips",
  timelines: "makework_sound_timelines",
  tracks: "makework_sound_tracks",
  regions: "makework_sound_regions",
} as const;

export interface Clip {
  id: number; name: string; url: string; credit: string; author: string; license: string; source: string;
  mime: string; size: number; duration: number;
}
export interface Timeline { id: number; name: string; bpm: number; gain: number; effects: Effect[] }
export interface Track {
  id: number; timelineId: number; name: string; position: number; gain: number; pan: number;
  mute: boolean; solo: boolean; mono: boolean; color: string; effects: Effect[];
}
export interface Region {
  id: number; timelineId: number; trackId: number; clipId: number; start: number; offset: number; length: number;
  gain: number; fadeIn: number; fadeOut: number; rate: number; effects: Effect[];
}

export const clipDrag = "application/x-makework-sound-clip";
export const isFreesoundPreview = (url: string) => /^https:\/\/([\w-]+\.)*freesound\.org\//i.test(url);

export const trackColors = ["#5b8def", "#e0795a", "#58b37f", "#c46fd6", "#d8b44a", "#4fb9c4", "#e06b8f", "#8a8f98"];

const num = (v: unknown, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? v : Number.isFinite(Number(v)) && v !== null && v !== "" ? Number(v) : fallback);

export const toClip = (r: Row): Clip => ({
  id: r.id, name: String(r.name ?? ""), url: String(r.url ?? ""), credit: String(r.credit ?? ""),
  author: String(r.author ?? ""), license: String(r.license ?? ""), source: String(r.source ?? ""), mime: String(r.mime ?? ""),
  size: num(r.size, 0), duration: num(r.duration, 0),
});
export const toTimeline = (r: Row): Timeline => ({
  id: r.id, name: String(r.name ?? "Timeline"), bpm: num(r.bpm, 120), gain: num(r.gain, 1), effects: parseEffects(r.effects),
});
export const toTrack = (r: Row): Track => ({
  id: r.id, timelineId: num(r.timeline_id, 0), name: String(r.name ?? "Track"), position: num(r.position, 0), gain: num(r.gain, 1),
  pan: num(r.pan, 0), mute: !!num(r.mute, 0), solo: !!num(r.solo, 0), mono: !!num(r.mono, 0), color: String(r.color || trackColors[0]), effects: parseEffects(r.effects),
});
export const toRegion = (r: Row): Region => ({
  id: r.id, timelineId: num(r.timeline_id, 0), trackId: num(r.track_id, 0), clipId: num(r.clip_id, 0), start: num(r.start, 0),
  offset: num(r.offset, 0), length: num(r.length, 1), gain: num(r.gain, 1), fadeIn: num(r.fade_in, 0), fadeOut: num(r.fade_out, 0),
  rate: num(r.rate, 1), effects: parseEffects(r.effects),
});

// Region fields as their columns.
export function regionColumns(r: Partial<Region>) {
  const out: Record<string, string | number> = {};
  if (r.timelineId !== undefined) out.timeline_id = r.timelineId;
  if (r.trackId !== undefined) out.track_id = r.trackId;
  if (r.clipId !== undefined) out.clip_id = r.clipId;
  for (const key of ["start", "offset", "length", "gain", "rate"] as const) if (r[key] !== undefined) out[key] = r[key]!;
  if (r.fadeIn !== undefined) out.fade_in = r.fadeIn;
  if (r.fadeOut !== undefined) out.fade_out = r.fadeOut;
  if (r.effects !== undefined) out.effects = JSON.stringify(r.effects);
  return out;
}

export function trackColumns(t: Partial<Track>) {
  const out: Record<string, string | number> = {};
  if (t.timelineId !== undefined) out.timeline_id = t.timelineId;
  for (const key of ["name", "position", "gain", "pan", "color"] as const) if (t[key] !== undefined) out[key] = t[key]!;
  if (t.mute !== undefined) out.mute = t.mute ? 1 : 0;
  if (t.solo !== undefined) out.solo = t.solo ? 1 : 0;
  if (t.mono !== undefined) out.mono = t.mono ? 1 : 0;
  if (t.effects !== undefined) out.effects = JSON.stringify(t.effects);
  return out;
}

export function timelineColumns(t: Partial<Timeline>) {
  const out: Record<string, string | number> = {};
  for (const key of ["name", "bpm", "gain"] as const) if (t[key] !== undefined) out[key] = t[key]!;
  if (t.effects !== undefined) out.effects = JSON.stringify(t.effects);
  return out;
}

// Rows deleted by an action stay with `deleted` set, so undo brings them back with the same id.
export const isDeleted = (r: Row) => !!r.deleted;

// Licenses that rule out commercial use (Creative Commons NC).
export const nonCommercial = (license: string) => /\/by(-sa)?-nc|noncommercial/i.test(license);

export const regionEnd = (r: Pick<Region, "start" | "length">) => r.start + r.length;
export const timelineEnd = (regions: Region[]) => regions.reduce((end, r) => Math.max(end, regionEnd(r)), 0);

export function formatTime(seconds: number, precise = true) {
  const s = Math.max(0, seconds);
  const m = Math.floor(s / 60);
  const rest = s - m * 60;
  return `${m}:${(precise ? rest.toFixed(2) : Math.floor(rest).toString()).padStart(precise ? 5 : 2, "0")}`;
}

export const formatSize = (n: number) => n < 1048576 ? Math.ceil(n / 1024) + " KB" : (n / 1048576).toFixed(1) + " MB";

// The two halves of a region cut at `at` (timeline seconds), or null when `at` isn't inside it.
export function splitRegion<R extends Omit<Region, "id">>(r: R, at: number): [Partial<Region>, R] | null {
  if (at <= r.start + 0.005 || at >= regionEnd(r) - 0.005) return null;
  return [
    { length: at - r.start, fadeOut: 0, fadeIn: Math.min(r.fadeIn, at - r.start) },
    { ...r, start: at, offset: r.offset + (at - r.start) * r.rate, length: regionEnd(r) - at, fadeIn: 0, fadeOut: Math.min(r.fadeOut, regionEnd(r) - at) },
  ];
}

// What cutting [from, to) out of the timeline does to each region: moved, trimmed, removed or split in two.
export function cutTime(regions: Region[], from: number, to: number) {
  const cut = to - from;
  const changes: { id: number; values: Partial<Region> }[] = [];
  const removed: number[] = [];
  const added: Omit<Region, "id">[] = [];
  const fit = (r: Region, length: number) => ({ fadeIn: Math.min(r.fadeIn, length), fadeOut: Math.min(r.fadeOut, length) });
  for (const r of regions) {
    const end = regionEnd(r);
    if (end <= from) continue;
    if (r.start >= to) changes.push({ id: r.id, values: { start: r.start - cut } });
    else if (r.start >= from && end <= to) removed.push(r.id);
    else if (r.start < from && end > to) {
      changes.push({ id: r.id, values: { length: from - r.start, ...fit(r, from - r.start), fadeOut: 0 } });
      const { id: _, ...rest } = r;
      added.push({ ...rest, start: from, offset: r.offset + (to - r.start) * r.rate, length: end - to, fadeIn: 0, fadeOut: Math.min(r.fadeOut, end - to) });
    } else if (r.start < from) changes.push({ id: r.id, values: { length: from - r.start, ...fit(r, from - r.start) } });
    else changes.push({ id: r.id, values: { start: from, offset: r.offset + (to - r.start) * r.rate, length: end - to, ...fit(r, end - to) } });
  }
  return { changes, removed, added };
}

// A region's level over time as points (timeline seconds, gain) joined by straight lines.
export function levelPoints(r: Pick<Region, "start" | "length" | "gain" | "fadeIn" | "fadeOut">): [number, number][] {
  const fadeIn = Math.min(r.fadeIn, r.length);
  const fadeOut = Math.min(r.fadeOut, r.length - fadeIn);
  const end = r.start + r.length;
  return [
    [r.start, fadeIn > 0 ? 0 : r.gain], [r.start + fadeIn, r.gain], [end - fadeOut, r.gain], [end, fadeOut > 0 ? 0 : r.gain],
  ];
}

export function levelAt(points: [number, number][], t: number) {
  if (t <= points[0]![0]) return points[0]![1];
  for (let i = 1; i < points.length; i++) {
    const [t1, v1] = points[i]!;
    const [t0, v0] = points[i - 1]!;
    if (t <= t1) return t1 > t0 ? v0 + ((v1 - v0) * (t - t0)) / (t1 - t0) : v1;
  }
  return points.at(-1)![1];
}
