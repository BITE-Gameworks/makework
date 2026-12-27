import { expect, it, vi } from "vitest";
import type { Changes } from "../../../../src/plugins/batch";
import { runSteps, saveSteps, type StepTimeline } from "../../../../src/plugins/builtin/media/timelineSteps";
import { soundKit } from "../../../../src/plugins/builtin/sound/agentSkills";
import { regionColumns, tables, timelineColumns, trackColumns, type Clip, type Region, type Track } from "../../../../src/plugins/builtin/sound/model";
import { videoKit } from "../../../../src/plugins/builtin/video/agentSkills";
import type { Clip as VideoClip, Region as VideoRegion, Timeline as VideoTimeline, Track as VideoTrack } from "../../../../src/plugins/builtin/video/model";

const clips = [{ id: 1, name: "Drums.wav", duration: 8 }, { id: 2, name: "Voice.wav", duration: 3 }] as Clip[];
const timeline: StepTimeline = { id: 5, name: "Mix", bpm: 120, gain: 1, effects: [] };
const track = { id: 10, timelineId: 5, name: "Beat", position: 0, gain: 1, pan: 0, mute: false, solo: false, mono: false, color: "", effects: [] } as Track;
const region = { id: 20, trackId: 10, timelineId: 5, clipId: 1, start: 0, offset: 0, length: 8, gain: 1, fadeIn: 0, fadeOut: 0, rate: 1, effects: [] } as Region;
const start = { timeline, tracks: [track], regions: [region] };
const run = (...steps: Record<string, unknown>[]) => runSteps(start, steps, soundKit(clips));

it("adds clips on a free track and keeps them within their clip", () => {
  const { tracks, regions, last } = run({ do: "add", clip: "voice", at: 2, length: 60, fade_out: 1 });
  expect(tracks.map((t) => t.name)).toEqual(["Beat", "Track 2"]);
  expect(regions[1]).toMatchObject({ id: last, trackId: tracks[1]!.id, clipId: 2, start: 2, length: 3, fadeOut: 1 });
});

it("splits, removes what is left over and closes the gap", () => {
  const { regions } = run({ do: "split", at: 2 }, { do: "split", at: 4 }, { do: "remove", region: "last", close: true }, { do: "effect", region: 20, type: "echo" });
  expect(regions.map((r) => [r.start, r.length, r.offset])).toEqual([[0, 2, 0], [2, 2, 2]]);
  expect(regions[0]!.effects.map((e) => e.type)).toEqual(["echo"]);
});

it("says which step can't be done, and leaves the timeline as it was", () => {
  expect(() => run({ do: "set", region: 20, gain: 2 }, { do: "add", clip: "Bass" })).toThrow(/Nothing was changed. Step 2 \(add\): No clip "Bass"/);
  expect(region.gain).toBe(1);
});

it("saves only what changed, with new tracks before what is put on them", () => {
  const changes = { insert: vi.fn(() => ({ $id: 0 })), update: vi.fn() };
  const columns = { ...tables, timelineColumns, trackColumns, regionColumns };
  saveSteps(changes as unknown as Changes, 3, start, run({ do: "set", region: 20, gain: 0.5 }), columns);
  expect(changes.insert).not.toHaveBeenCalled();
  expect(changes.update.mock.calls).toEqual([[tables.regions, { gain: 0.5 }, { id: 20 }]]);
  changes.update.mockClear();
  saveSteps(changes as unknown as Changes, 3, start, run({ do: "set", region: 20, track: "New" }), columns);
  expect(changes.insert.mock.calls.map((c: unknown[]) => c[0])).toEqual([tables.tracks, tables.regions]);
  expect((changes.insert.mock.calls as unknown[][])[1]![1]).toMatchObject({ track_id: { $id: 0 }, clip_id: 1 });
  expect(changes.update.mock.calls).toEqual([[tables.regions, { deleted: true }, { id: 20 }]]);
});

it("puts video, titles and animated values on a timeline", () => {
  const videos = [{ id: 1, name: "Beach.mp4", kind: "video", duration: 10, made: {} }] as unknown as VideoClip[];
  const movie = { ...timeline, width: 1920, height: 1080, fps: 30, background: "" } as VideoTimeline;
  const { regions } = runSteps<VideoTimeline, VideoTrack, VideoRegion>({ timeline: movie, tracks: [], regions: [] }, [
    { do: "add", clip: "Beach", scale: 1.5 }, { do: "key", region: "last", name: "scale", at: 0, value: 1 }, { do: "key", region: "last", name: "scale", at: 10, value: 1.2 },
    { do: "title", text: "Summer", at: 1, length: 3, color: "#ffcc00" },
  ], videoKit(videos, []));
  expect(regions[0]).toMatchObject({ kind: "clip", length: 10, look: { scale: 1.5, keys: { scale: [{ t: 0, v: 1 }, { t: 10, v: 1.2 }] } } });
  expect(regions[1]).toMatchObject({ kind: "title", start: 1, length: 3, look: { title: { text: "Summer", color: "#ffcc00" } } });
  expect(regions[1]!.trackId).not.toBe(regions[0]!.trackId);
});
