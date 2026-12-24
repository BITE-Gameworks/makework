// The channel's clips and timelines, and what can be done to them.
import { createMemo } from "solid-js";
import { ShownError } from "../../../api/client";
import type { Credit } from "../../../core/credits";
import type { ChannelContext, SourceItem } from "../../types";
import { createRows, freeName, type Columns, type Draft, type Ref } from "../media/createRows";
import type { TimelineEdit } from "../media/regions";
import { createSources, followSources, newerItem } from "../media/sources";
import {
  clipColumns, creditColumns, isAudioFile, regionColumns, tables, timelineColumns, toClip, toRegion, toTimeline, toTrack, trackColumns,
  type Clip, type Region, type Timeline, type Track,
} from "./model";
import { trackColors } from "../media/colors";

export function createSound(ctx: ChannelContext) {
  const { state, loaded, load, act, preview, endPreview } = createRows<{ clips: Clip; timelines: Timeline; tracks: Track; regions: Region }>(ctx, {
    clips: { table: tables.clips, read: toClip, columns: (c) => clipColumns(c as Clip), order: (a, b) => b.id - a.id },
    timelines: { table: tables.timelines, read: toTimeline, columns: timelineColumns, order: (a, b) => a.id - b.id },
    tracks: { table: tables.tracks, read: toTrack, columns: trackColumns, order: (a, b) => a.position - b.position || a.id - b.id },
    regions: { table: tables.regions, read: toRegion, columns: regionColumns },
  });

  const tracksOf = (timelineId: number) => state.tracks.filter((t) => t.timelineId === timelineId);
  const regionsOf = (timelineId: number) => state.regions.filter((r) => r.timelineId === timelineId);
  const regionValues = (r: Omit<Region, "id">) => regionColumns(r);

  const sources = createSources(ctx, { table: tables.sources, usable: isAudioFile, linked: () => state.clips.flatMap((c) => (c.link ? [c.link] : [])) });
  followSources({
    sources, saved: () => state.clips, canEdit: () => ctx.can("edit_content"),
    save: (clip, { url, mime, size }) => ctx.api.update(tables.clips, { url, mime, size, duration: 0 }, { id: clip.id }),
  });
  // Each with the version of its file it should play now.
  const clips = createMemo(() => state.clips.map((clip) => {
    const item = newerItem(sources, clip);
    return item ? { ...clip, url: item.url, mime: item.mime, size: item.size, duration: 0 } : clip;
  }));
  async function insertClip(values: Columns, credits: Credit[]) {
    const columns = creditColumns(credits);
    const [id] = await act("Add sound", "add", (d) => void d.insert(tables.clips, { ...values, ...columns })).catch((e) => {
      if (columns.credits && /column/i.test((e as Error).message)) throw new ShownError("Keeping several credits with a sound needs a newer Audio plugin in this workspace: update it from the bar above.");
      throw e;
    });
    return id!;
  }
  // A sound from a file in another channel: the one already here, unless that is locked to a version.
  async function linkClip(channelId: number, picked: SourceItem, credits: Credit[] = [], duration = 0) {
    const have = state.clips.find((c) => c.link?.channelId === channelId && c.link.itemId === picked.id && !c.link.locked);
    if (have) return have.id;
    const item = await sources.ready(channelId, picked);
    return insertClip({
      name: freeName(item.name, state.clips), url: item.url, mime: item.mime, size: item.size, duration, link_channel: channelId, link_item: item.id, link_locked: false,
    }, credits);
  }

  return {
    state, clips, sources, loaded, load, tracksOf, regionsOf, act, endPreview,

    // A new sound, its file kept in the connected channel that takes files, else here. Null when the user cancelled.
    async addClip(file: File, credits: Credit[] = [], duration = 0) {
      const to = sources.target();
      if (!to) return ctx.files!.upload(file, ({ url, name, mime, size }) => insertClip({ url, name: freeName(name, state.clips), mime, size, duration }, credits));
      const item = await ctx.sources!.add(to.id, file);
      return item && linkClip(to.id, item, credits, duration);
    },
    linkClip,
    lockClip: (id: number, locked: boolean) => act(locked ? "Keep this version" : "Follow new versions", "link", (d) => {
      const url = clips().find((c) => c.id === id)?.url;
      d.update(tables.clips, id, { link_locked: locked, ...(url ? { url } : {}) });
    }),
    renameClip: (id: number, name: string) => act("Rename sound", "rename", (d) => d.update(tables.clips, id, { name })),
    creditClip: (id: number, credits: Credit[]) => act("Change credits", "rename", (d) => {
      const several = (state.clips.find((c) => c.id === id)?.credits.length ?? 0) > 1;
      d.update(tables.clips, id, { ...(several ? { credits: "" } : {}), ...creditColumns(credits) });
    }),
    async deleteClip(id: number) {
      if (state.regions.some((r) => r.clipId === id)) throw new Error("Remove this sound from the timelines that use it first.");
      await act("Delete sound", "delete", (d) => d.remove(tables.clips, id));
    },

    async addTimeline(name: string) {
      const [id] = await act("Add timeline", "add", (d) => {
        const timeline = d.insert(tables.timelines, { name, bpm: 120, gain: 1, effects: "[]" });
        d.insert(tables.tracks, { ...trackColumns(newTrack(0, 0)), timeline_id: timeline });
      });
      return id!;
    },
    deleteTimeline: (id: number) => act("Delete timeline", "delete", (d) => {
      for (const r of regionsOf(id)) d.remove(tables.regions, r.id);
      for (const t of tracksOf(id)) d.remove(tables.tracks, t.id);
      d.remove(tables.timelines, id);
    }),
    setTimeline: (id: number, values: Partial<Timeline>, label = "Change timeline") =>
      act(label, "rename", (d) => d.update(tables.timelines, id, timelineColumns(values))),
    previewTimeline: (id: number, values: Partial<Timeline>) => preview(tables.timelines, id, values),

    addTrack: async (timelineId: number) =>
      (await act("Add track", "add", (d) => void d.insert(tables.tracks, trackColumns(nextTrack(timelineId)))))[0]!,
    // Inserts a track in a draft, for actions that put regions on it.
    // `index` counts the tracks one draft adds.
    draftTrack: (d: Draft, timelineId: number, values: Partial<Track> = {}, index = 0) => d.insert(tables.tracks, trackColumns({ ...nextTrack(timelineId, index), ...values })),
    setTrack: (id: number, values: Partial<Track>, label = "Change track") =>
      act(label, "rename", (d) => d.update(tables.tracks, id, trackColumns(values))),
    previewTrack: (id: number, values: Partial<Track>) => preview(tables.tracks, id, values),
    setTracks: (changes: { id: number; values: Partial<Track> }[], label: string) =>
      act(label, "rename", (d) => { for (const c of changes) d.update(tables.tracks, c.id, trackColumns(c.values)); }),
    deleteTrack: (id: number) => act("Delete track", "delete", (d) => {
      for (const r of state.regions.filter((x) => x.trackId === id)) d.remove(tables.regions, r.id);
      d.remove(tables.tracks, id);
    }),

    // Changes made on the timeline: each region changed, removed or added, as one undo step.
    editRegions: (label: string, icon: string, edit: TimelineEdit<Region>) => act(label, icon, (d) => {
      for (const c of edit.changes ?? []) d.update(tables.regions, c.id, regionColumns(c.values));
      for (const id of edit.removed ?? []) d.remove(tables.regions, id);
      for (const r of edit.added ?? []) d.insert(tables.regions, regionValues(r));
    }),
    addRegions: (regions: Omit<Region, "id">[], label = "Add sound") =>
      act(label, "add", (d) => { for (const r of regions) d.insert(tables.regions, regionValues(r)); }),
    draftRegion: (d: Draft, r: Omit<Region, "id" | "trackId">, trackId: number | Ref) =>
      d.insert(tables.regions, { ...regionValues({ ...r, trackId: 0 }), track_id: trackId }),
    setRegions: (changes: { id: number; values: Partial<Region> }[], label = "Edit regions", icon = "rename") =>
      act(label, icon, (d) => { for (const c of changes) d.update(tables.regions, c.id, regionColumns(c.values)); }),
    previewRegions: (changes: { id: number; values: Partial<Region> }[]) => { for (const c of changes) preview(tables.regions, c.id, c.values); },
    deleteRegions: (ids: number[]) => act("Delete regions", "delete", (d) => { for (const id of ids) d.remove(tables.regions, id); }),
  };

  function nextTrack(timelineId: number, index = 0) {
    const list = tracksOf(timelineId);
    return { ...newTrack(timelineId, list.length + index), position: (list.at(-1)?.position ?? -1) + 1 + index };
  }
}

export type Sound = ReturnType<typeof createSound>;

export const newTrack = (timelineId: number, index: number): Omit<Track, "id"> => ({
  timelineId, name: `Track ${index + 1}`, position: index, gain: 1, pan: 0, mute: false, solo: false, mono: false,
  color: trackColors[index % trackColors.length]!, effects: [],
});
