// The channel's clips and timelines as reactive lists, and changes to them that can be undone.
// Each action is one commit and one undo step. Deleting only marks rows, so undo and redo keep every id.
import { createMemo, createSignal, onCleanup } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import type { ApiValue } from "../../../api/types";
import { Changes } from "../../batch";
import type { ChannelContext, SourceItem } from "../../types";
import type { TimelineEdit } from "../media/regions";
import { createSources, followSources, newerItem } from "../media/sources";
import {
  clipColumns, isAudioFile, isDeleted, regionColumns, tables, timelineColumns, toClip, toRegion, toTimeline, toTrack, trackColors, trackColumns,
  type Clip, type Region, type Timeline, type Track,
} from "./model";

type Columns = Record<string, ApiValue>;
type Ref = ReturnType<Changes["insert"]>;
type Table = (typeof tables)[Exclude<keyof typeof tables, "sources" | "renders">];
type ListKey = "clips" | "timelines" | "tracks" | "regions";

const listOf: Record<Table, ListKey> = {
  [tables.clips]: "clips", [tables.timelines]: "timelines", [tables.tracks]: "tracks", [tables.regions]: "regions",
};

export interface ClipCredit { author?: string; license?: string; source?: string }

// The changes of one action, collected before they are sent.
export class Draft {
  readonly changes = new Changes();
  readonly inserts: { table: Table; ref: Ref }[] = [];
  readonly updates: { table: Table; id: number; before: Columns; after: Columns }[] = [];
  constructor(private readonly before: (table: Table, id: number) => Columns, private readonly where: Columns) {}

  // Values may hold another insert's ref, such as a region on a new track.
  insert(table: Table, values: Record<string, ApiValue | Ref>): Ref {
    const ref = this.changes.insert(table, { ...this.where, ...values });
    this.inserts.push({ table, ref });
    return ref;
  }
  update(table: Table, id: number, after: Columns) {
    const old = this.before(table, id);
    this.updates.push({ table, id, after, before: Object.fromEntries(Object.keys(after).map((k) => [k, old[k] ?? null])) });
    this.changes.update(table, after, { id });
  }
  remove(table: Table, id: number) {
    this.update(table, id, { deleted: true });
  }
}

export function createSound(ctx: ChannelContext) {
  const { api, channel, history } = ctx;
  const where = { channel_id: channel.id };
  const [state, setState] = createStore({ clips: [] as Clip[], timelines: [] as Timeline[], tracks: [] as Track[], regions: [] as Region[] });
  const [loaded, setLoaded] = createSignal(false);
  let revision = 0;

  async function load() {
    const current = ++revision;
    const [clips, timelines, tracks, regions] = await Promise.all(
      [tables.clips, tables.timelines, tables.tracks, tables.regions].map(async (t) => (await api.read(t, where)).filter((r) => !isDeleted(r))));
    if (current !== revision) return;
    setState("clips", reconcile(clips!.map(toClip).sort((a, b) => b.id - a.id), { key: "id" }));
    setState("timelines", reconcile(timelines!.map(toTimeline).sort((a, b) => a.id - b.id), { key: "id" }));
    setState("tracks", reconcile(tracks!.map(toTrack).sort((a, b) => a.position - b.position || a.id - b.id), { key: "id" }));
    setState("regions", reconcile(regions!.map(toRegion), { key: "id" }));
    for (const key of [...previewed.keys()]) if (!pending.has(key)) previewed.delete(key);
    setLoaded(true);
  }
  void load();
  onCleanup(api.onEvent(() => void load()));

  // Rows shown with values that aren't saved yet (a slider being dragged), and their saved columns for undo.
  const previewed = new Map<string, Columns>();
  const pending = new Set<string>();
  const columnsOf = (table: Table, row: object): Columns =>
    table === tables.regions ? regionColumns(row as Region) : table === tables.tracks ? trackColumns(row as Track)
      : table === tables.timelines ? timelineColumns(row as Timeline) : clipColumns(row as Clip);
  function savedColumns(table: Table, id: number): Columns {
    const key = `${table}:${id}`;
    if (previewed.has(key)) return previewed.get(key)!;
    const row = (state[listOf[table]] as { id: number }[]).find((r) => r.id === id);
    return { deleted: false, ...(row ? columnsOf(table, row) : {}) };
  }
  function preview<T extends { id: number }>(table: Table, id: number, values: Partial<T>) {
    const key = `${table}:${id}`;
    if (!previewed.has(key)) previewed.set(key, savedColumns(table, id));
    pending.add(key);
    setState(listOf[table] as "regions", (r) => r.id === id, values as Partial<Region>);
  }

  // Drops values shown but not saved.
  async function endPreview() {
    pending.clear();
    previewed.clear();
    await load();
  }

  // Runs an action as one commit and records it as one undo step. Returns the ids its inserts got.
  async function act(label: string, icon: string, build: (d: Draft) => void): Promise<number[]> {
    const draft = new Draft(savedColumns, where);
    build(draft);
    if (!draft.inserts.length && !draft.updates.length) return [];
    let ids: (number | null)[];
    try { ids = await draft.changes.send(api); }
    finally {
      for (const u of draft.updates) pending.delete(`${u.table}:${u.id}`);
    }
    for (const u of draft.updates) previewed.delete(`${u.table}:${u.id}`);
    await load();
    const inserted = draft.inserts.map((i) => ({ table: i.table, id: ids[i.ref.$id]! }));
    const apply = async (undo: boolean) => {
      const c = new Changes();
      const updates = undo ? [...draft.updates].reverse() : draft.updates;
      for (const i of inserted) c.update(i.table, { deleted: undo }, { id: i.id });
      for (const u of updates) c.update(u.table, undo ? u.before : u.after, { id: u.id });
      await c.send(api);
      await load();
    };
    history.push({ label, icon, undo: () => apply(true), redo: () => apply(false) });
    return inserted.map((i) => i.id);
  }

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
  function freeName(name: string) {
    const names = new Set(state.clips.map((clip) => clip.name));
    const stem = name.replace(/\.[^.]+$/, "");
    const extension = name.slice(stem.length);
    for (let i = 2; names.has(name); i++) name = stem + " " + i + extension;
    return name;
  }
  type Credit = ClipCredit & { text?: string };
  async function insertClip(values: Columns, credit: Credit) {
    const [id] = await act("Add sound", "add", (d) => void d.insert(tables.clips, {
      ...values, credit: credit.text ?? "", author: credit.author ?? "", license: credit.license ?? "", source: credit.source ?? "",
    }));
    return id!;
  }
  // A sound from a file in another channel: the one already here, unless that is locked to a version.
  async function linkClip(channelId: number, picked: SourceItem, credit: Credit = {}, duration = 0) {
    const have = state.clips.find((c) => c.link?.channelId === channelId && c.link.itemId === picked.id && !c.link.locked);
    if (have) return have.id;
    const item = await sources.ready(channelId, picked);
    return insertClip({
      name: freeName(item.name), url: item.url, mime: item.mime, size: item.size, duration, link_channel: channelId, link_item: item.id, link_locked: false,
    }, credit);
  }

  return {
    state, clips, sources, loaded, load, tracksOf, regionsOf, act, endPreview,

    // A new sound, its file kept in the connected channel that takes files, else here. Null when the user cancelled.
    async addClip(file: File, credit: Credit = {}, duration = 0) {
      const to = sources.target();
      if (!to) return ctx.files!.upload(file, ({ url, name, mime, size }) => insertClip({ url, name: freeName(name), mime, size, duration }, credit));
      const item = await ctx.sources!.add(to.id, file);
      return item && linkClip(to.id, item, credit, duration);
    },
    linkClip,
    lockClip: (id: number, locked: boolean) => act(locked ? "Keep this version" : "Follow new versions", "link", (d) => {
      const url = clips().find((c) => c.id === id)?.url;
      d.update(tables.clips, id, { link_locked: locked, ...(url ? { url } : {}) });
    }),
    renameClip: (id: number, name: string) => act("Rename sound", "rename", (d) => d.update(tables.clips, id, { name })),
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
    draftTrack: (d: Draft, timelineId: number) => d.insert(tables.tracks, trackColumns(nextTrack(timelineId))),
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

  function nextTrack(timelineId: number) {
    const list = tracksOf(timelineId);
    return { ...newTrack(timelineId, list.length), position: (list.at(-1)?.position ?? -1) + 1 };
  }
}

export type Sound = ReturnType<typeof createSound>;

export const newTrack = (timelineId: number, index: number): Omit<Track, "id"> => ({
  timelineId, name: `Track ${index + 1}`, position: index, gain: 1, pan: 0, mute: false, solo: false, mono: false,
  color: trackColors[index % trackColors.length]!, effects: [],
});
