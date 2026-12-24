// An Audio channel's timelines as sounds other channels can use: their mix, kept as a file (media/renders).
import type { PluginClient } from "../../../api/client";
import type { ChannelFiles, CreditSource, FileSource } from "../../types";
import { decode, render, type Mix } from "../media/audioEngine";
import { readContent } from "../media/content";
import { encodeOpus } from "../media/opus";
import { timelineEnd } from "../media/regions";
import { keepRender, rendersIn, type Work } from "../media/renders";
import { creditsWithLinks, isDeleted, tables, toClip, toRegion, toTimeline, toTrack } from "./model";

const mixRate = 48000;

async function rowsOf(api: PluginClient, channelId: number) {
  const [clips, timelines, tracks, regions] = await Promise.all(
    [tables.clips, tables.timelines, tables.tracks, tables.regions].map(async (t) => (await api.read(t, { channel_id: channelId })).filter((r) => !isDeleted(r))));
  return { clips: clips!.map(toClip), timelines: timelines!.map(toTimeline), tracks: tracks!.map(toTrack), regions: regions!.map(toRegion) };
}

// A timeline's mix as a file to make, null when the timeline is gone or empty.
export async function timelineWork(api: PluginClient, files: ChannelFiles, channelId: number, timelineId: number): Promise<Work | null> {
  const rows = await rowsOf(api, channelId);
  const timeline = rows.timelines.find((t) => t.id === timelineId);
  const tracks = rows.tracks.filter((t) => t.timelineId === timelineId);
  const regions = rows.regions.filter((r) => r.timelineId === timelineId);
  if (!timeline || !regions.length) return null;
  const used = new Set(regions.map((r) => r.clipId));
  const clips = rows.clips.filter((c) => used.has(c.id));
  return {
    madeFrom: JSON.stringify([timeline.gain, timeline.effects, tracks, regions, clips.map((c) => [c.id, c.url])]),
    async render() {
      const buffers: Mix["buffers"] = new Map();
      for (const clip of clips) {
        const blob = await readContent(files, clip.url);
        if (!blob) throw new Error(`${clip.name} hasn't synced to this device yet.`);
        buffers.set(clip.id, await decode(blob));
      }
      const sound = await render({ timeline, tracks, regions, buffers }, 0, timelineEnd(regions), { rate: mixRate });
      return new File([await encodeOpus(sound)], `${timeline.name}.webm`, { type: "audio/webm" });
    },
  };
}

export const soundSource: FileSource = {
  linkKind: "timeline",
  async list({ api, channel }) {
    const [{ clips, timelines, regions }, renders] = await Promise.all([
      rowsOf(api, channel.id), rendersIn({ api, channelId: channel.id, table: tables.renders })]);
    const links = new Map(clips.flatMap((c) => (c.link ? [[c.id, c.link] as const] : [])));
    return timelines.map((t) => ({
      id: t.id, parentId: null, kind: "file", name: t.name, mime: "audio/webm", size: 0, url: renders.get(t.id)?.url ?? "",
      uses: regions.flatMap((r) => (r.timelineId === t.id && links.has(r.clipId) ? [links.get(r.clipId)!] : [])),
    }));
  },
  async make({ api, channel, files }, itemId) {
    const work = await timelineWork(api, files!, channel.id, itemId);
    if (!work) throw new Error("That timeline is empty.");
    return keepRender({ api, files: files!, channelId: channel.id, table: tables.renders }, itemId, work);
  },
};

export const soundCredits: CreditSource = {
  async list({ api, channel }, { items, all }) {
    const { clips, regions } = await rowsOf(api, channel.id);
    const used = new Set(regions.filter((r) => !items || items.includes(r.timelineId)).map((r) => r.clipId));
    return clips.filter((c) => all || used.has(c.id)).flatMap(creditsWithLinks);
  },
};
