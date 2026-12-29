// A Video channel's timelines as videos other channels can use, kept as files (media/renders).
import { mergeCredits } from "../../../core/credits";
import type { PluginClient } from "../../../api/client";
import type { ChannelContext, CreditSource, FileSource, ImageEffect } from "../../types";
import { timelineEnd } from "../media/regions";
import { keepRender, rendersIn, type Work } from "../media/renders";
import type { VideoContainer } from "../media/video/write";
import { clipsIn, type Project } from "./compositor";
import type { Fit, Shape } from "./exporting";
import { creditsWithLinks, tables, toClip, toRegion, toTimeline, toTrack, type Clip, type Timeline } from "./model";

// How a video sent to another channel was made (MadeFrom.how).
export interface VideoHow { container: VideoContainer; shape: Shape; fit: Fit; scale: number; range: { from: number; to: number } | null }

type Reads = Pick<ChannelContext, "files" | "convert"> & { imageEffects?(): ImageEffect[] };

async function readProject(api: PluginClient, channelId: number): Promise<Project & { clips: Clip[]; timelines: Timeline[] }> {
  const [clips, timelines, tracks, regions] = await Promise.all(
    [tables.clips, tables.timelines, tables.tracks, tables.regions].map(async (t) => (await api.read(t, { channel_id: channelId })).filter((r) => !r.deleted)));
  const all = { timelines: timelines!.map(toTimeline), tracks: tracks!.map(toTrack).sort((a, b) => a.position - b.position || a.id - b.id), regions: regions!.map(toRegion) };
  const regionsOf = (id: number) => all.regions.filter((r) => r.timelineId === id);
  const byId = new Map(clips!.map(toClip).map((clip) => {
    const inner = clip.made.timelineId ? all.timelines.find((t) => t.id === clip.made.timelineId) : undefined;
    return [clip.id, inner ? { ...clip, width: inner.width, height: inner.height, fps: inner.fps, hasSound: true, duration: timelineEnd(regionsOf(inner.id)) } : clip];
  }));
  return {
    clips: [...byId.values()], timelines: all.timelines, clip: (id) => byId.get(id), timeline: (id) => all.timelines.find((t) => t.id === id),
    tracksOf: (id) => all.tracks.filter((t) => t.timelineId === id), regionsOf,
  };
}

// A timeline's video as a file to make, null when the timeline is gone or empty.
export async function timelineWork(api: PluginClient, reads: Reads, channelId: number, timelineId: number): Promise<Work | null> {
  const project = await readProject(api, channelId);
  const timeline = project.timeline(timelineId);
  const end = timelineEnd(project.regionsOf(timelineId));
  if (!timeline || !end) return null;
  const clips = clipsIn(project, timelineId);
  const inside = [timelineId, ...clips.flatMap((c) => (c.made.timelineId ? [c.made.timelineId] : []))];
  return {
    madeFrom: JSON.stringify([
      inside.map((id) => [{ ...project.timeline(id), name: "" }, project.tracksOf(id).map((t) => ({ ...t, name: "", color: "" })), project.regionsOf(id)]),
      clips.map((c) => [c.id, c.url, c.made.cameras]),
    ]),
    async render(signal = new AbortController().signal) {
      const { renderVideo } = await import("./exporting");
      const { width, height, fps, name } = timeline;
      const even = (v: number) => Math.max(2, Math.round(v / 2) * 2);
      const blob = await renderVideo({ ctx: reads, project, effects: () => reads.imageEffects?.() ?? [], timelineId, from: 0, to: end, signal },
        { container: "mp4", width: even(width), height: even(height), fps, onProgress() {} });
      return new File([blob!], `${name}.mp4`, { type: "video/mp4" });
    },
  };
}

export const videoSource: FileSource = {
  linkKind: "timeline",
  async list({ api, channel }) {
    const [project, renders] = await Promise.all([readProject(api, channel.id), rendersIn({ api, channelId: channel.id, table: tables.renders })]);
    return project.timelines.map((t) => ({
      id: t.id, parentId: null, kind: "file", name: `${t.name}.mp4`, mime: "video/mp4", size: 0, url: renders.get(t.id)?.url ?? "",
      uses: clipsIn(project, t.id).flatMap((c) => (c.link ? [c.link] : [])),
    }));
  },
  async remake({ api, channel, files, convert, imageEffects }, itemId, how) {
    const { container, shape, fit, scale, range }: VideoHow = { container: "mp4", shape: "timeline", fit: "blur", scale: 1, range: null, ...JSON.parse(how || "{}") as Partial<VideoHow> };
    const project = await readProject(api, channel.id);
    const timeline = project.timeline(itemId);
    const end = timelineEnd(project.regionsOf(itemId));
    if (!timeline || !end) throw new Error("That timeline is gone or empty.");
    const { renderVideo, shapedSize } = await import("./exporting");
    const { from, to } = range && range.from < end ? { from: range.from, to: Math.min(range.to, end) } : { from: 0, to: end };
    const blob = await renderVideo({ ctx: { files, convert }, project, effects: () => imageEffects?.() ?? [], timelineId: itemId, from, to, signal: new AbortController().signal },
      { container, ...shapedSize(timeline, shape, scale), fps: timeline.fps, fit: shape === "timeline" ? undefined : fit, onProgress() {} });
    return new File([blob!], `${timeline.name}.${container}`, { type: `video/${container}` });
  },
  async make({ api, channel, files, convert, imageEffects }, itemId) {
    const work = await timelineWork(api, { files, convert, imageEffects }, channel.id, itemId);
    if (!work) throw new Error("That timeline is empty.");
    return keepRender({ api, files: files!, channelId: channel.id, table: tables.renders }, itemId, work);
  },
};

export const videoCredits: CreditSource = {
  async list({ api, channel }, { items, all }) {
    const project = await readProject(api, channel.id);
    const clips = all ? project.clips : (items ?? project.timelines.map((t) => t.id)).flatMap((id) => clipsIn(project, id));
    return mergeCredits(clips.flatMap(creditsWithLinks));
  },
};
