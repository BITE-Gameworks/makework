import { expect, it } from "vitest";
import type { Project } from "../../../../src/plugins/builtin/video/compositor";
import { mixOf } from "../../../../src/plugins/builtin/video/mix";
import { plainLook, type Clip, type Region, type Timeline, type Track } from "../../../../src/plugins/builtin/video/model";

it("names every made sound a timeline needs, in timelines inside it too", () => {
  const reversed = (id: number, timelineId: number, clipId: number) => ({ id, timelineId, trackId: timelineId, clipId, kind: "clip", start: id, offset: id, length: 1, gain: 1, fadeIn: 0, fadeOut: 0, rate: 1, effects: [], look: { ...plainLook, reverse: true }, steady: null }) as Region;
  const regions = [...Array.from({ length: 40 }, (_, i) => reversed(i + 1, 1, 1)), reversed(50, 1, 2), reversed(60, 2, 1)];
  const clips = [{ id: 1, kind: "audio", hasSound: true, duration: 100, url: "a", made: {} }, { id: 2, kind: "timeline", hasSound: true, duration: 61, url: "", made: { timelineId: 2 } }] as unknown as Clip[];
  const project: Project = {
    clip: (id) => clips.find((c) => c.id === id), timeline: (id) => ({ id, gain: 1, effects: [] }) as unknown as Timeline,
    tracksOf: (id) => [{ id, timelineId: id, effects: [] }] as unknown as Track[], regionsOf: (id) => regions.filter((r) => r.timelineId === id),
  };
  const sound = {} as AudioBuffer;
  const made = new Map<string, AudioBuffer>();
  for (let round = 0; round < 60; round++) {
    const [job] = mixOf(project, 1, () => sound, made).jobs;
    if (!job) break;
    made.set(job.key, sound);
  }
  const { jobs, keys, mix } = mixOf(project, 1, () => sound, made);
  expect([jobs.length, mix.regions.length]).toEqual([0, 41]);
  expect(keys.every((key) => made.has(key))).toBe(true);
  expect(new Set(keys).size).toBe(42);
});
