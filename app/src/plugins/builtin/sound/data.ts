// The channel's clips and timelines as reactive lists, and changes to them that can be undone.
import { createSignal, onCleanup } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import type { ChannelContext } from "../../types";
import {
  regionColumns, tables, timelineColumns, toClip, toRegion, toTimeline, toTrack, trackColors, trackColumns,
  type Clip, type Region, type Timeline, type Track,
} from "./model";

type Columns = Record<string, string | number>;

export function createSound(ctx: ChannelContext) {
  const { api, channel, history } = ctx;
  const where = { channel_id: channel.id };
  const [state, setState] = createStore({ clips: [] as Clip[], timelines: [] as Timeline[], tracks: [] as Track[], regions: [] as Region[] });
  const [loaded, setLoaded] = createSignal(false);
  let revision = 0;

  async function load() {
    const current = ++revision;
    const [clips, timelines, tracks, regions] = await Promise.all(
      [tables.clips, tables.timelines, tables.tracks, tables.regions].map((t) => api.read(t, where)));
    if (current !== revision) return;
    setState("clips", reconcile(clips!.map(toClip).sort((a, b) => b.id - a.id), { key: "id" }));
    setState("timelines", reconcile(timelines!.map(toTimeline).sort((a, b) => a.id - b.id), { key: "id" }));
    setState("tracks", reconcile(tracks!.map(toTrack).sort((a, b) => a.position - b.position || a.id - b.id), { key: "id" }));
    setState("regions", reconcile(regions!.map(toRegion), { key: "id" }));
    setLoaded(true);
  }
  void load();
  onCleanup(api.onEvent(() => void load()));

  // Rows as they were, for undo: changed columns only.
  function rowColumns(table: string, id: number): Columns {
    if (table === tables.regions) return regionColumns(state.regions.find((r) => r.id === id) ?? {});
    if (table === tables.tracks) return trackColumns(state.tracks.find((t) => t.id === id) ?? {});
    if (table === tables.timelines) return timelineColumns(state.timelines.find((t) => t.id === id) ?? {});
    return {};
  }

  async function update(table: string, changes: { id: number; values: Columns }[], label: string, icon = "rename") {
    const before = changes.map(({ id, values }) => {
      const old = rowColumns(table, id);
      return { id, values: Object.fromEntries(Object.keys(values).map((k) => [k, old[k]!])) };
    });
    const apply = async (list: { id: number; values: Columns }[]) => {
      await Promise.all(list.map(({ id, values }) => api.update(table, values, { id })));
      await load();
    };
    await apply(changes);
    history.push({ label, icon, undo: () => apply(before), redo: () => apply(changes) });
  }

  async function insert(table: string, values: Columns[], label: string, icon = "add") {
    let ids = await Promise.all(values.map((v) => api.insert(table, { ...where, ...v })));
    await load();
    history.push({
      label, icon,
      undo: async () => { await Promise.all(ids.map((id) => api.delete(table, { id }))); await load(); },
      redo: async () => { ids = await Promise.all(values.map((v) => api.insert(table, { ...where, ...v }))); await load(); },
    });
    return ids;
  }

  async function remove(table: string, rows: { id: number; values: Columns }[], label: string) {
    let ids = rows.map((r) => r.id);
    await Promise.all(ids.map((id) => api.delete(table, { id })));
    await load();
    history.push({
      label, icon: "delete",
      undo: async () => { ids = await Promise.all(rows.map((r) => api.insert(table, { ...where, ...r.values }))); await load(); },
      redo: async () => { await Promise.all(ids.map((id) => api.delete(table, { id }))); await load(); },
    });
  }

  const tracksOf = (timelineId: number) => state.tracks.filter((t) => t.timelineId === timelineId);
  const regionsOf = (timelineId: number) => state.regions.filter((r) => r.timelineId === timelineId);

  return {
    state, loaded, load, tracksOf, regionsOf,

    async addClip(file: File, credit = "", duration = 0) {
      return ctx.files!.upload(file, async ({ url, name, mime, size }) => {
        const id = await api.insert(tables.clips, { ...where, url, name, mime, size, credit, duration });
        await load();
        return id;
      });
    },
    async renameClip(id: number, name: string) {
      await api.update(tables.clips, { name }, { id });
      await load();
    },
    async deleteClip(id: number) {
      if (state.regions.some((r) => r.clipId === id)) throw new Error("Remove this sound from the timelines that use it first.");
      await api.delete(tables.clips, { id });
      await load();
    },

    async addTimeline(name: string) {
      const id = await api.insert(tables.timelines, { ...where, name, bpm: 120, gain: 1, effects: "[]" });
      await api.insert(tables.tracks, { ...where, ...trackColumns(newTrack(id, 0)) });
      await load();
      return id;
    },
    async deleteTimeline(id: number) {
      await Promise.all([
        ...regionsOf(id).map((r) => api.delete(tables.regions, { id: r.id })),
        ...tracksOf(id).map((t) => api.delete(tables.tracks, { id: t.id })),
      ]);
      await api.delete(tables.timelines, { id });
      await load();
    },
    setTimeline: (id: number, values: Partial<Timeline>, label = "Change timeline") =>
      update(tables.timelines, [{ id, values: timelineColumns(values) }], label),

    async addTrack(timelineId: number, values: Partial<Track> = {}) {
      const list = tracksOf(timelineId);
      const track = { ...newTrack(timelineId, list.length), position: (list.at(-1)?.position ?? 0) + 1, ...values };
      return (await insert(tables.tracks, [trackColumns(track)], "Add track"))[0]!;
    },
    setTrack: (id: number, values: Partial<Track>, label = "Change track") =>
      update(tables.tracks, [{ id, values: trackColumns(values) }], label),
    async deleteTrack(id: number) {
      const regions = state.regions.filter((r) => r.trackId === id);
      if (regions.length) await remove(tables.regions, regions.map((r) => ({ id: r.id, values: regionColumns(r) })), "Delete regions");
      const t = state.tracks.find((x) => x.id === id);
      if (t) await remove(tables.tracks, [{ id, values: trackColumns(t) }], "Delete track");
    },

    addRegions: (regions: Omit<Region, "id">[], label = "Add sound") =>
      insert(tables.regions, regions.map((r) => regionColumns(r)), label),
    setRegions: (changes: { id: number; values: Partial<Region> }[], label = "Edit regions", icon?: string) =>
      update(tables.regions, changes.map((c) => ({ id: c.id, values: regionColumns(c.values) })), label, icon),
    deleteRegions: (ids: number[]) =>
      remove(tables.regions, state.regions.filter((r) => ids.includes(r.id)).map((r) => ({ id: r.id, values: regionColumns(r) })), "Delete regions"),
  };
}

export type Sound = ReturnType<typeof createSound>;

export const newTrack = (timelineId: number, index: number): Omit<Track, "id"> => ({
  timelineId, name: `Track ${index + 1}`, position: index, gain: 1, pan: 0, mute: false, solo: false, mono: false,
  color: trackColors[index % trackColors.length]!, effects: [],
});
