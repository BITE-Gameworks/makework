import { describe, expect, it } from "vitest";
import type { Mix, MixRegion } from "../../../../src/plugins/builtin/media/audioEngine";
import { pickedSound } from "../../../../src/plugins/builtin/media/pickedSound";

const region = (id: number, start: number, length: number) => ({ id, trackId: 1, clipId: id, start, length, offset: 0, gain: 1, fadeIn: 0, fadeOut: 0, rate: 1, effects: [] }) as MixRegion;
const mix: Mix = { timeline: { gain: 1, effects: [] }, tracks: [], regions: [region(1, 0, 4), region(2, 6, 2)], buffers: new Map() };
const pick = (ids: number[], range: { from: number; to: number } | null) => pickedSound(mix, ids.map((id) => ({ id })), range, (r) => `clip ${r.id}`);

describe("pickedSound", () => {
  it("takes the selected regions, with the range as the part to change", () => {
    expect(pick([1], null)).toMatchObject({ name: "clip 1", at: 0, seconds: 4 });
    expect(pick([1], { from: 1, to: 9 })).toMatchObject({ at: 0, seconds: 4, part: { from: 1, to: 4 } });
    expect(pick([1, 2], { from: 9, to: 10 })).toMatchObject({ name: "2 regions", at: 0, seconds: 8 });
    expect(pick([1, 2], { from: 9, to: 10 })?.part).toBeUndefined();
  });

  it("takes the range without regions, and nothing where nothing is heard", () => {
    expect(pick([], { from: 3, to: 7 })).toMatchObject({ at: 3, seconds: 4 });
    expect(pick([], { from: 4.5, to: 5.5 })).toBeNull();
    expect(pick([], null)).toBeNull();
  });

  it("says when a sound isn't here yet", async () => {
    await expect(pick([1], null)!.render(44100)).rejects.toThrow(/haven't loaded/);
  });
});
