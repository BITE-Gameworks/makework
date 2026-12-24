import type { Row } from "../../../api/types";
import { parseCredits, type Credit } from "../../../core/credits";
import { parseEffects, type Effect } from "../media/audioEffects";
import type { MixRegion, MixTrack } from "../media/audioEngine";
import { trackColors } from "../media/colors";
import type { FileLink } from "../media/sources";

export const tables = {
  clips: "makework_sound_clips",
  timelines: "makework_sound_timelines",
  tracks: "makework_sound_tracks",
  regions: "makework_sound_regions",
  sources: "makework_sound_sources",
  renders: "makework_sound_renders",
} as const;

export interface Clip {
  id: number; name: string; url: string; credits: Credit[];
  mime: string; size: number; duration: number;
  // The file in another channel this sound is from.
  link: FileLink | null;
}
export interface Timeline { id: number; name: string; bpm: number; gain: number; effects: Effect[] }
export interface Track extends MixTrack { timelineId: number; name: string; position: number; color: string }
export interface Region extends MixRegion { timelineId: number }

export const isAudioFile = ({ name, mime }: { name: string; mime: string }) => mime.startsWith("audio/") || /\.(wav|mp3|ogg|oga|flac|m4a|aac|opus)$/i.test(name);

export const clipDrag = "application/x-makework-sound-clip";
export const isFreesoundPreview = (url: string) => /^https:\/\/([\w-]+\.)*freesound\.org\//i.test(url);

const num = (v: unknown, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? v : Number.isFinite(Number(v)) && v !== null && v !== "" ? Number(v) : fallback);

// One credit is kept in columns of its own, several (a mix of sounds) as JSON in `credits`.
function creditsOf(r: Row): Credit[] {
  const several = parseCredits(r.credits);
  return several.length ? several : parseCredits([{ made: r.credit, author: r.author, license: r.license, source: r.source }]);
}
export function creditColumns(credits: Credit[]): Record<string, string> {
  const one = credits[0] ?? {};
  const plain = credits.length < 2 && !one.link && !one.title;
  return {
    credit: "", author: "", license: "", source: "",
    ...(plain ? { credit: one.made ?? "", author: one.author ?? "", license: one.license ?? "", source: one.source ?? "" } : { credits: JSON.stringify(credits) }),
  };
}

// A clip's credits to keep with a sound made of it: named, and with the file it is from.
export const creditsWithLinks = ({ name, credits, link }: Pick<Clip, "name" | "credits" | "link">): Credit[] => {
  const from = link ? { link: { channelId: link.channelId, itemId: link.itemId } } : {};
  return credits.length ? credits.map((c) => ({ title: name, ...c, ...(c.link ? {} : from) })) : [{ title: name, ...from }];
};

export const toClip = (r: Row): Clip => ({
  id: r.id, name: String(r.name ?? ""), url: String(r.url ?? ""), credits: creditsOf(r), mime: String(r.mime ?? ""),
  size: num(r.size, 0), duration: num(r.duration, 0),
  link: num(r.link_item, 0) ? { channelId: num(r.link_channel, 0), itemId: num(r.link_item, 0), locked: r.link_locked === true } : null,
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

export const clipColumns = ({ link, credits, ...clip }: Clip) =>
  ({ ...clip, credits: "", ...creditColumns(credits), link_channel: link?.channelId ?? null, link_item: link?.itemId ?? null, link_locked: link?.locked ?? false });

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

export const formatSize = (n: number) => n < 1048576 ? Math.ceil(n / 1024) + " KB" : (n / 1048576).toFixed(1) + " MB";
