// Layers as the frames of an animation.
import { describe, expect, it } from "vitest";
import { frameLayers, playOrder, sheetColumns, showsIn, type FrameSettings } from "../../../../src/plugins/builtin/paint/frames";

const layers = [1, 2, 3, 4].map((id) => ({ id, visible: id !== 3 }));
const settings: FrameSettings = { fps: 12, order: "up", pingPong: false, hidden: false, held: [1], left: [], onion: false, onionBefore: 1, onionAfter: 1, onionOpacity: 0.3, loop: true };
const ids = (changes: Partial<FrameSettings> = {}) => frameLayers(layers, { ...settings, ...changes }).map((l) => l.id);

describe("animation frames", () => {
  it("are the visible layers that aren't in every frame or left out, either way up", () => {
    expect(ids()).toEqual([2, 4]);
    expect(ids({ order: "down" })).toEqual([4, 2]);
    expect(ids({ hidden: true })).toEqual([2, 3, 4]);
    expect(ids({ hidden: true, left: [2] })).toEqual([3, 4]);
  });

  it("show their own layer and the ones in every frame", () => {
    const shown = (s: FrameSettings) => layers.filter((l) => showsIn(l, 2, s)).map((l) => l.id);
    expect(shown(settings)).toEqual([1, 2]);
    expect(shown({ ...settings, held: [1, 3] })).toEqual([1, 2]);
    expect(shown({ ...settings, held: [1, 3], hidden: true })).toEqual([1, 2, 3]);
  });

  it("go back without showing either end twice", () => {
    expect(playOrder(4, true)).toEqual([0, 1, 2, 3, 2, 1]);
    expect(playOrder(2, true)).toEqual([0, 1]);
    expect(playOrder(3, false)).toEqual([0, 1, 2]);
  });

  it("fill a sheet about as wide as it is high", () => {
    expect([sheetColumns(5, 0), sheetColumns(9, 0), sheetColumns(5, 8), sheetColumns(5, 2)]).toEqual([3, 3, 5, 2]);
  });
});
