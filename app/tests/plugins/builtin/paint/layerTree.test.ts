// Layers in groups, with masks and clipping.
import { describe, expect, it } from "vitest";
import { ghosts } from "../../../../src/plugins/builtin/paint/frames";
import { clipRuns, inOrder, maskOf, ownerOf, siblingsIn, unitOf, units, withInside } from "../../../../src/plugins/builtin/paint/layerTree";
import type { Layer } from "../../../../src/plugins/builtin/paint/model";

const row = (id: number, extra: Partial<Layer> = {}) => ({ id, z: id, kind: "layer", parentId: null, clip: false, ...extra }) as Layer;
const ids = (layers: Layer[]) => layers.map((l) => l.id);

describe("layer order", () => {
  const rows = [row(1), row(2, { kind: "group" }), row(3, { parentId: 2 }), row(4, { parentId: 2, z: 1 }), row(5, { kind: "mask", parentId: 2 }), row(6, { clip: true })];
  const layers = inOrder(rows);

  it("puts what is in a group before it, and a mask before what it masks", () => {
    expect(ids(layers)).toEqual([1, 4, 3, 5, 2, 6]);
    expect(maskOf(layers, 2)?.id).toBe(5);
    expect(ownerOf(layers, layers.find((l) => l.id === 5)!)?.id).toBe(2);
    expect(ids(withInside(layers, layers.find((l) => l.id === 2)!)).sort()).toEqual([2, 3, 4, 5]);
  });

  it("makes a frame of each layer or group with what is clipped to it", () => {
    expect(ids(units(layers))).toEqual([1, 2]);
    expect(unitOf(layers, 4)?.id).toBe(2);
    expect(unitOf(layers, 6)?.id).toBe(2);
    expect(clipRuns(siblingsIn(layers, null)).map((r) => ids(r.clipped))).toEqual([[], [6]]);
  });

  it("keeps layers whose group is gone or inside itself, and drops masks of nothing", () => {
    expect(ids(inOrder([row(1, { parentId: 9 }), row(2, { kind: "mask", parentId: 9 })]))).toEqual([1]);
    const looped = inOrder([row(1, { kind: "group", parentId: 2 }), row(2, { kind: "group", parentId: 1 }), row(3, { parentId: 1 })]);
    expect(ids(looped).sort()).toEqual([1, 2, 3]);
  });
});

describe("onion skin", () => {
  it("shows the frames around one, the nearest on top, around the end when it loops", () => {
    const s = { onionBefore: 2, onionAfter: 1, loop: false };
    expect(ghosts(2, 5, s)).toEqual([{ frame: 0, away: -2 }, { frame: 3, away: 1 }, { frame: 1, away: -1 }]);
    expect(ghosts(0, 5, s)).toEqual([{ frame: 1, away: 1 }]);
    expect(ghosts(0, 5, { ...s, loop: true }).map((g) => g.frame)).toEqual([3, 1, 4]);
  });
});
