import { expect, it } from "vitest";
import { closeGaps, cutTime, dragRegion, openGap, splitRegion, type Drag, type Region } from "../../../../src/plugins/builtin/media/regions";

const region = (id: number, start: number, length: number, more: Partial<Region> = {}): Region =>
  ({ id, trackId: 1, clipId: 1, start, length, offset: 0, gain: 1, fadeIn: 0, fadeOut: 0, rate: 1, ...more });
const drag = (mode: Drag["mode"], dt: number, ids = [1]): Drag => ({ mode, dt, ids, tracks: 0, copy: false, value: 0 });

it("closes the gap a removed region leaves, on its own track", () => {
  const { removed, changes } = closeGaps([region(1, 0, 2), region(2, 2, 3), region(3, 5, 1), region(4, 5, 1, { trackId: 2 })], [2]);
  expect(removed).toEqual([2]);
  expect(changes).toEqual([{ id: 3, values: { start: 2 } }]);
});

it("opens room inside a region and before the later ones", () => {
  const { changes, added } = openGap([region(1, 0, 4), region(2, 4, 1)], 1, 2);
  expect(changes).toMatchObject([{ id: 1, values: { length: 1 } }, { id: 2, values: { start: 6 } }]);
  expect(added).toMatchObject([{ start: 3, offset: 1, length: 3 }]);
});

it("slips within the clip, and moves the cut between two regions", () => {
  expect(dragRegion(region(1, 5, 2, { offset: 3 }), drag("slip", 1), [1], 6)).toMatchObject({ start: 5, length: 2, offset: 2 });
  expect(dragRegion(region(1, 5, 2, { offset: 3 }), drag("slip", -9), [1], 6).offset).toBe(4);
  const roll = drag("roll", 1, [1, 2]);
  expect(dragRegion(region(1, 0, 2), roll, [1], 9)).toMatchObject({ start: 0, length: 3 });
  expect(dragRegion(region(2, 2, 2), roll, [1], 9)).toMatchObject({ start: 3, offset: 1, length: 1 });
});

it("lets a still picture start earlier than it was placed", () => {
  expect(dragRegion(region(1, 5, 2), drag("trim-start", -3), [1], null)).toMatchObject({ start: 2, offset: -3, length: 5 });
});

it("keeps a reversed sound playing the same when it is cut", () => {
  const turned = { ...region(1, 0, 4, { offset: 1 }), effects: [{ type: "reverse", on: true, values: {} }] };
  const { id: _, ...rest } = turned;
  const [first, second] = splitRegion(rest, 1)!;
  expect([first.offset, first.length, second.offset, second.length]).toEqual([4, 1, 1, 3]);
  expect(dragRegion(turned, drag("trim-start", 1), [1], 9)).toMatchObject({ start: 1, offset: 1, length: 3 });
  expect(dragRegion(turned, drag("trim-end", 5), [1], 9)).toMatchObject({ start: 0, offset: 0, length: 5 });
  const cut = cutTime([turned], 1, 2);
  expect([cut.changes![0]!.values.offset, cut.added![0]!.offset]).toEqual([4, 1]);
});
