import { describe, expect, it } from "vitest";
import { ApiClient } from "../../../../src/api/client";
import { MockTransport } from "../../../../src/mock/transport";
import { MockBackend } from "../../../../src/system/backend";
import { declaredManifestFromRow, declaredPlugin, resolveDeclared } from "../../../../src/system/declared";
import type { ClientPlugin } from "../../../../src/plugins/types";
import manifest from "../../../../src/plugins/builtin/sound/manifest.json";
import { applySampleEffects, newEffect, parseEffects } from "../../../../src/plugins/builtin/media/audioEffects";
import { cutTime, dragRegion, levelAt, levelPoints, snapTime, splitRegion, type Drag } from "../../../../src/plugins/builtin/media/regions";
import { encodeWav } from "../../../../src/plugins/builtin/media/wav";
import { regionColumns, toRegion, type Region } from "../../../../src/plugins/builtin/sound/model";
import { createSound } from "../../../../src/plugins/builtin/sound/data";
import { historyFor } from "../../../../src/core/history";
import type { ChannelContext } from "../../../../src/plugins/types";
import { createRoot } from "solid-js";

async function soundApi() {
  const declared = declaredManifestFromRow({ manifest: JSON.stringify(resolveDeclared({ manifest } as unknown as ClientPlugin)) });
  const backend = new MockBackend();
  backend.load(declaredPlugin(declared!));
  return new ApiClient(new MockTransport(backend)).plugin("sound");
}

describe("sound", () => {
  it("keeps source credit and file refs in the right channel", async () => {
    const api = await soundApi();
    const clip = { channel_id: 1, name: "Bird", url: "mwc:test", mime: "audio/wav", size: 84, credit: "Creator", duration: 1.5 };
    await api.insert("makework_sound_clips", clip);
    expect(await api.read("makework_sound_clips", { channel_id: 1 })).toMatchObject([clip]);
    expect(await api.read("makework_sound_clips", { channel_id: 2 })).toEqual([]);
  });

  it("stores regions with their effects", async () => {
    const api = await soundApi();
    const region = { timelineId: 1, trackId: 2, clipId: 3, start: 1.5, offset: 0.25, length: 2, gain: 0.5, fadeIn: 0.1, fadeOut: 0.2, rate: 1.25, effects: [newEffect("echo")] };
    const id = await api.insert("makework_sound_regions", { channel_id: 1, ...regionColumns(region) });
    const [row] = await api.read("makework_sound_regions", { id });
    expect(toRegion(row!)).toEqual({ id, ...region });
  });

  it("drops unknown effects and fills missing values", () => {
    expect(parseEffects('[{"type":"nope"},{"type":"echo","values":{"time":1}}]')).toEqual([
      { type: "echo", on: true, values: { ...newEffect("echo").values, time: 1 } },
    ]);
  });

  it("runs sample effects in order and leaves the source alone", () => {
    const source = [new Float32Array([0, 0.25, 0.5])];
    const out = applySampleEffects(source, [newEffect("reverse"), { ...newEffect("normalize"), values: { db: 0 } }], 8);
    expect([...out[0]!]).toEqual([1, 0.5, 0]);
    expect([...source[0]!]).toEqual([0, 0.25, 0.5]);
  });

  it("encodes 16 and 24-bit WAV", async () => {
    const data = new Float32Array([1, -1]);
    const audio = { length: 2, sampleRate: 8, numberOfChannels: 1, getChannelData: () => data };
    const wav16 = new DataView(await encodeWav(audio, 16).arrayBuffer());
    expect([wav16.getUint16(34, true), wav16.getUint32(40, true), wav16.getInt16(44, true), wav16.getInt16(46, true)]).toEqual([16, 4, 32767, -32767]);
    const wav24 = new DataView(await encodeWav(audio, 24).arrayBuffer());
    expect([wav24.getUint32(40, true), wav24.getUint8(44), wav24.getUint8(45), wav24.getUint8(46)]).toEqual([6, 255, 255, 127]);
  });

  const region = (values: Partial<Region>): Region => ({
    id: 1, timelineId: 1, trackId: 1, clipId: 1, start: 0, offset: 0, length: 4, gain: 1, fadeIn: 0, fadeOut: 0, rate: 1, effects: [], ...values,
  });

  it("splits a region where its source continues", () => {
    const [first, second] = splitRegion(region({ start: 1, offset: 0.5, rate: 2, fadeIn: 3, fadeOut: 0.5 }), 2)!;
    expect(first).toEqual({ length: 1, fadeOut: 0, fadeIn: 1 });
    expect(second).toMatchObject({ start: 2, offset: 2.5, length: 3, fadeIn: 0, fadeOut: 0.5 });
    expect(splitRegion(region({}), 4)).toBeNull();
  });

  it("cuts time out of every region", () => {
    const { changes, removed, added } = cutTime([
      region({ id: 1, start: 0, length: 1 }), region({ id: 2, start: 1.5, length: 0.5 }), region({ id: 3, start: 0.5, length: 3, fadeIn: 2 }),
      region({ id: 4, start: 1.5, length: 1, fadeIn: 0.75 }), region({ id: 5, start: 5, length: 1 }),
    ], 1, 2);
    expect(removed).toEqual([2]);
    expect(changes).toEqual([
      { id: 3, values: { length: 0.5, fadeIn: 0.5, fadeOut: 0 } },
      { id: 4, values: { start: 1, offset: 0.5, length: 0.5, fadeIn: 0.5, fadeOut: 0 } },
      { id: 5, values: { start: 4 } },
    ]);
    expect(added).toEqual([expect.objectContaining({ start: 1, offset: 1.5, length: 1.5, fadeIn: 0 })]);
  });

  it("drags regions within their clip and tracks", () => {
    const drag = (values: Partial<Drag>): Drag => ({ mode: "move", ids: [1], dt: 0, tracks: 0, copy: false, value: 0, ...values });
    const r = region({ trackId: 1, start: 2, offset: 1, length: 4, rate: 2 });
    expect(dragRegion(r, drag({ dt: -5, tracks: 9 }), [1, 2], 20)).toMatchObject({ start: 0, trackId: 2 });
    expect(dragRegion(r, drag({ mode: "trim-start", dt: -3 }), [1], 20)).toMatchObject({ start: 1.5, offset: 0, length: 4.5 });
    expect(dragRegion(r, drag({ mode: "trim-end", dt: 50 }), [1], 20)).toMatchObject({ length: 9.5 });
  });
  it("snaps to the nearer of the grid and an edge in reach", () => {
    expect(snapTime(1.1, 1, [], 0.05)).toBe(1);
    expect(snapTime(1.3, 1, [1.32], 0.05)).toBe(1.32);
    expect(snapTime(1.3, 1, [1.4], 0.05)).toBe(1);
  });
  it("finds a region's level inside its fades", () => {
    const points = levelPoints(region({ start: 1, length: 4, gain: 0.5, fadeIn: 1, fadeOut: 2 }));
    expect([0, 1.5, 2.5, 4, 5].map((t) => levelAt(points, t))).toEqual([0, 0.25, 0.5, 0.25, 0]);
  });

  it("undoes and redoes with the same rows, one step per action", async () => {
    const api = await soundApi();
    const history = historyFor("sound-test");
    const ctx = { api, channel: { id: 1 }, history, active: () => true, can: () => true } as unknown as ChannelContext;
    const sound = createRoot(() => createSound(ctx));
    const timeline = await sound.addTimeline("Timeline");
    const [track] = sound.tracksOf(timeline);
    const regionValues = { timelineId: timeline, trackId: track!.id, clipId: 1, start: 0, offset: 0, length: 2, gain: 1, fadeIn: 0, fadeOut: 0, rate: 1, effects: [] };
    const [id] = await sound.addRegions([regionValues]);
    await sound.setRegions([{ id: id!, values: { start: 3 } }], "Move");
    await sound.deleteTrack(track!.id);
    expect(sound.regionsOf(timeline)).toEqual([]);
    await history.undo();
    expect(sound.regionsOf(timeline)).toMatchObject([{ id, trackId: track!.id, start: 3 }]);
    await history.undo();
    await history.undo();
    expect(sound.regionsOf(timeline)).toEqual([]);
    await history.redo();
    await history.redo();
    expect(sound.regionsOf(timeline)).toMatchObject([{ id, start: 3 }]);
  });

  it("saves a previewed value with the value from before the preview for undo", async () => {
    const api = await soundApi();
    const history = historyFor("sound-preview-test");
    const sound = createRoot(() => createSound({ api, channel: { id: 1 }, history, active: () => true, can: () => true } as unknown as ChannelContext));
    const timeline = await sound.addTimeline("Timeline");
    sound.previewTimeline(timeline, { gain: 0.5 });
    sound.previewTimeline(timeline, { gain: 0.25 });
    await sound.setTimeline(timeline, { gain: 0.25 }, "Volume");
    await history.undo();
    expect(sound.state.timelines[0]!.gain).toBe(1);
  });

  it("takes a preview back at once, so the next one starts from the saved work", async () => {
    const api = await soundApi();
    const sound = createRoot(() => createSound({ api, channel: { id: 1 }, history: historyFor("sound-preview-back"), active: () => true, can: () => true } as unknown as ChannelContext));
    const timeline = await sound.addTimeline("Timeline");
    sound.previewTimeline(timeline, { effects: [newEffect("echo")] });
    sound.previewTimeline(timeline, { effects: [newEffect("reverb")], gain: 0.5 });
    void sound.endPreview();
    expect(sound.state.timelines[0]).toMatchObject({ effects: [], gain: 1 });
    await sound.setTimeline(timeline, { bpm: 90 });
    expect(sound.state.timelines[0]).toMatchObject({ effects: [], gain: 1, bpm: 90 });
  });

  it("undoes only what nobody changed since", async () => {
    const api = await soundApi();
    const history = historyFor("sound-shared-undo-test");
    const sound = createRoot(() => createSound({ api, channel: { id: 1 }, history, active: () => true, can: () => true } as unknown as ChannelContext));
    const timeline = await sound.addTimeline("Timeline");
    await sound.setTimeline(timeline, { gain: 0.5, bpm: 90 }, "Change");
    await api.update("makework_sound_timelines", { gain: 0.75 }, { id: timeline });
    await history.undo();
    await sound.load();
    expect(sound.state.timelines[0]).toMatchObject({ gain: 0.75, bpm: 120 });
    await history.redo();
    await sound.load();
    expect(sound.state.timelines[0]).toMatchObject({ gain: 0.75, bpm: 90 });
  });
});
