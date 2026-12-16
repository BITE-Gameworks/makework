import type { Row } from "../../../api/types";
import { parseEffects, type Effect } from "./effects";

export const tables = {
  clips: "makework_sound_clips",
  timelines: "makework_sound_timelines",
  tracks: "makework_sound_tracks",
  regions: "makework_sound_regions",
} as const;

export interface Clip { id: number; name: string; url: string; credit: string; mime: string; size: number; duration: number }
export interface Timeline { id: number; name: string; bpm: number; gain: number; effects: Effect[] }
export interface Track {
  id: number; timelineId: number; name: string; position: number; gain: number; pan: number;
  mute: boolean; solo: boolean; mono: boolean; color: string; effects: Effect[];
}
export interface Region {
  id: number; timelineId: number; trackId: number; clipId: number; start: number; offset: number; length: number;
  gain: number; fadeIn: number; fadeOut: number; rate: number; effects: Effect[];
}

export const trackColors = ["#5b8def", "#e0795a", "#58b37f", "#c46fd6", "#d8b44a", "#4fb9c4", "#e06b8f", "#8a8f98"];

const num = (v: unknown, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? v : Number.isFinite(Number(v)) && v !== null && v !== "" ? Number(v) : fallback);

export const toClip = (r: Row): Clip => ({
  id: r.id, name: String(r.name ?? ""), url: String(r.url ?? ""), credit: String(r.credit ?? ""), mime: String(r.mime ?? ""),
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

export const regionEnd = (r: Region) => r.start + r.length;
export const timelineEnd = (regions: Region[]) => regions.reduce((end, r) => Math.max(end, regionEnd(r)), 0);

export function formatTime(seconds: number, precise = true) {
  const s = Math.max(0, seconds);
  const m = Math.floor(s / 60);
  const rest = s - m * 60;
  return `${m}:${(precise ? rest.toFixed(2) : Math.floor(rest).toString()).padStart(precise ? 5 : 2, "0")}`;
}

export const formatSize = (n: number) => n < 1048576 ? Math.ceil(n / 1024) + " KB" : (n / 1048576).toFixed(1) + " MB";
