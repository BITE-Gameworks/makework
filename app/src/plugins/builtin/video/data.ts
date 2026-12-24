// The channel's clips and timelines, and what can be done to them.
import { createMemo } from "solid-js";
import { unwrap } from "solid-js/store";
import type { ChannelContext, SourceItem } from "../../types";
import { trackColors } from "../media/colors";
import { createRows, freeName, type Draft, type Ref } from "../media/createRows";
import { timelineEnd, type TimelineEdit } from "../media/regions";
import { createSources, followSources, newerItem } from "../media/sources";
import type { Project } from "./compositor";
import {
  clipColumns, kindOfFile, regionColumns, tables, timelineColumns, toClip, toRegion, toSettings, toTimeline, toTrack, trackColumns,
  type Clip, type Region, type Settings, type Timeline, type Track,
} from "./model";

export type NewClip = Omit<Clip, "id">;
export type NewRegion = Omit<Region, "id">;

// `describe` finds out what a file from another channel holds.
export function createVideo(ctx: ChannelContext, describe: (item: SourceItem) => Promise<Partial<Clip>>) {
  const { state, loaded, act, preview, endPreview } = createRows<{ clips: Clip; timelines: Timeline; tracks: Track; regions: Region; settings: Settings }>(ctx, {
    clips: { table: tables.clips, read: toClip, columns: clipColumns, order: (a, b) => b.id - a.id },
    timelines: { table: tables.timelines, read: toTimeline, columns: timelineColumns, order: (a, b) => a.id - b.id },
    tracks: { table: tables.tracks, read: toTrack, columns: trackColumns, order: (a, b) => a.position - b.position || a.id - b.id },
    regions: { table: tables.regions, read: toRegion, columns: regionColumns },
    settings: { table: tables.settings, read: toSettings, columns: ({ lightCopies }) => ({ light_copies: lightCopies ?? true }) },
  });
  const tracksOf = (timelineId: number) => state.tracks.filter((t) => t.timelineId === timelineId);
  const regionsOf = (timelineId: number) => state.regions.filter((r) => r.timelineId === timelineId);

  const sources = createSources(ctx, { table: tables.sources, usable: (item) => !!kindOfFile(item), linked: () => state.clips.flatMap((c) => (c.link ? [c.link] : [])) });
  followSources({
    sources, saved: () => state.clips, canEdit: () => ctx.can("edit_content"),
    save: async (clip, item) => {
      const { url, mime, size } = item;
      const found = await describe(item).catch(() => ({}));
      await ctx.api.update(tables.clips, clipColumns({ size, ...found, url, mime, previewUrl: "" }), { id: clip.id });
    },
  });
  // Each with the version of its file it should show now, and timelines used as clips as they are now.
  const clips = createMemo(() => new Map(state.clips.map((clip) => {
    const timeline = clip.made.timelineId ? state.timelines.find((t) => t.id === clip.made.timelineId) : undefined;
    if (timeline) {
      const { name, width, height, fps } = timeline;
      return [clip.id, { ...clip, name, width, height, fps, hasSound: true, duration: timelineEnd(regionsOf(timeline.id)) }];
    }
    const item = newerItem(sources, clip);
    return [clip.id, item ? { ...clip, url: item.url, mime: item.mime, size: item.size, previewUrl: "" } : clip];
  })));

  function newTrack(timelineId: number, above: boolean): Omit<Track, "id"> {
    const list = tracksOf(timelineId);
    return {
      timelineId, name: `Track ${list.length + 1}`, gain: 1, pan: 0, mute: false, solo: false, mono: false, hidden: false, effects: [],
      position: above ? (list[0]?.position ?? 1) - 1 : (list.at(-1)?.position ?? -1) + 1, color: trackColors[list.length % trackColors.length]!,
    };
  }
  // The timelines as they are now, which later edits don't change.
  function copy(): Project {
    const all = structuredClone(unwrap(state));
    const kept = structuredClone(new Map([...clips()].map(([id, clip]) => [id, unwrap(clip)])));
    return {
      clip: (id) => kept.get(id), timeline: (id) => all.timelines.find((t) => t.id === id),
      tracksOf: (id) => all.tracks.filter((t) => t.timelineId === id), regionsOf: (id) => all.regions.filter((r) => r.timelineId === id),
    };
  }
  const used = (id: number) => state.regions.some((r) => r.clipId === id && r.kind === "clip") || state.clips.some((c) => c.made.cameras?.some((camera) => camera.clipId === id));

  return {
    state, clips, sources, loaded, act, endPreview, tracksOf, regionsOf, copy,

    addClip: async (clip: NewClip) => (await act("Add clip", "add", (d) => void d.insert(tables.clips, clipColumns({ ...clip, name: freeName(clip.name, state.clips) }))))[0]!,
    lightCopies: () => state.settings[0]?.lightCopies ?? true,
    setLightCopies: (on: boolean) => act("Small copies of videos", "download", (d) => {
      const [now] = state.settings;
      if (now) d.update(tables.settings, now.id, { light_copies: on });
      else d.insert(tables.settings, { light_copies: on });
    }),
    // The clip already made from a file in another channel, unless it is locked to a version.
    linkedClip: (channelId: number, item: SourceItem) => state.clips.find((c) => c.link?.channelId === channelId && c.link.itemId === item.id && !c.link.locked),
    setClip: (id: number, values: Partial<Clip>, label: string, icon = "rename") => act(label, icon, (d) => d.update(tables.clips, id, clipColumns(values))),
    // What was found out about a clip's file, which nobody undoes.
    describeClip: (id: number, values: Partial<Clip>) => ctx.api.update(tables.clips, clipColumns(values), { id }),
    async deleteClips(ids: number[]) {
      if (ids.some(used)) throw new Error("Remove it from the timelines and camera clips that use it first.");
      await act(ids.length === 1 ? "Delete clip" : "Delete clips", "delete", (d) => { for (const id of ids) d.remove(tables.clips, id); });
    },

    async addTimeline(values: Omit<Timeline, "id">) {
      const [id] = await act("Add timeline", "add", (d) => {
        const timeline = d.insert(tables.timelines, timelineColumns(values));
        for (const [i, name] of ["Video 2", "Video 1", "Sound"].entries()) d.insert(tables.tracks, { ...trackColumns({ ...newTrack(0, false), name, position: i, color: trackColors[i]! }), timeline_id: timeline });
      });
      return id!;
    },
    // A new timeline with copies of tracks and the regions on them. Its id is the action's first.
    draftTimeline(d: Draft, values: Omit<Timeline, "id">, tracks: Track[], regions: Region[]) {
      const timeline = d.insert(tables.timelines, timelineColumns(values));
      for (const track of tracks) {
        const copy = d.insert(tables.tracks, { ...trackColumns(track), timeline_id: timeline });
        for (const r of regions) if (r.trackId === track.id) d.insert(tables.regions, { ...regionColumns(r), timeline_id: timeline, track_id: copy });
      }
    },
    setTimeline: (id: number, values: Partial<Timeline>, label = "Change timeline") => act(label, "rename", (d) => d.update(tables.timelines, id, timelineColumns(values))),
    previewTimeline: (id: number, values: Partial<Timeline>) => preview(tables.timelines, id, values),
    async deleteTimeline(id: number) {
      const own = state.clips.filter((c) => c.made.timelineId === id);
      if (own.some((c) => used(c.id))) throw new Error("Another timeline uses this one as a clip. Remove it there first.");
      await act("Delete timeline", "delete", (d) => {
        for (const c of own) d.remove(tables.clips, c.id);
        for (const r of regionsOf(id)) d.remove(tables.regions, r.id);
        for (const t of tracksOf(id)) d.remove(tables.tracks, t.id);
        d.remove(tables.timelines, id);
      });
    },

    addTrack: async (timelineId: number) => (await act("Add track", "add", (d) => void d.insert(tables.tracks, trackColumns(newTrack(timelineId, true)))))[0]!,
    draftTrack: (d: Draft, timelineId: number, above = true, values: Partial<Track> = {}) => d.insert(tables.tracks, trackColumns({ ...newTrack(timelineId, above), ...values })),
    setTrack: (id: number, values: Partial<Track>, label: string) => act(label, "rename", (d) => d.update(tables.tracks, id, trackColumns(values))),
    previewTrack: (id: number, values: Partial<Track>) => preview(tables.tracks, id, values),
    setTracks: (changes: { id: number; values: Partial<Track> }[], label: string) => act(label, "rename", (d) => { for (const c of changes) d.update(tables.tracks, c.id, trackColumns(c.values)); }),
    deleteTrack: (id: number) => act("Delete track", "delete", (d) => {
      for (const r of state.regions.filter((x) => x.trackId === id)) d.remove(tables.regions, r.id);
      d.remove(tables.tracks, id);
    }),

    editRegions: (label: string, icon: string, edit: TimelineEdit<Region>) => act(label, icon, (d) => draftEdit(d, edit)),
    draftEdit,
    draftRegion: (d: Draft, r: Omit<NewRegion, "trackId">, trackId: number | Ref) => d.insert(tables.regions, { ...regionColumns(r), track_id: trackId }),
    setRegions: (changes: { id: number; values: Partial<Region> }[], label: string, icon = "rename") =>
      act(label, icon, (d) => { for (const c of changes) d.update(tables.regions, c.id, regionColumns(c.values)); }),
    previewRegions: (changes: { id: number; values: Partial<Region> }[]) => { for (const c of changes) preview(tables.regions, c.id, c.values); },
  };

  function draftEdit(d: Draft, edit: TimelineEdit<Region>) {
    for (const c of edit.changes ?? []) d.update(tables.regions, c.id, regionColumns(c.values));
    for (const id of edit.removed ?? []) d.remove(tables.regions, id);
    for (const r of edit.added ?? []) d.insert(tables.regions, regionColumns(r));
  }
}

export type VideoData = ReturnType<typeof createVideo>;
