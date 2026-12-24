import { describe, expect, it } from "vitest";
import type { Project } from "../../../../src/plugins/builtin/video/compositor";
import { atRate, clipLength, cutTo, isInside, pointOnTimeline, toggleKey, valueAt, withValue } from "../../../../src/plugins/builtin/video/editing";
import {
  localTime, lookAt, plainLook, plainMask, regionColumns, sourceTime, toLook, toRegion, type Clip, type Look, type Region,
} from "../../../../src/plugins/builtin/video/model";
import type { Row } from "../../../../src/api/types";

const region = (values: Partial<Region> = {}): Region => ({
  id: 1, timelineId: 1, trackId: 1, clipId: 1, kind: "clip", start: 10, offset: 2, length: 4, gain: 1, fadeIn: 0, fadeOut: 0, rate: 1, effects: [], look: plainLook, steady: null, ...values,
});
const clip = (values: Partial<Clip> = {}): Clip => ({
  id: 1, name: "a", kind: "video", url: "u", previewUrl: "", mime: "", size: 0, duration: 10, width: 100, height: 50, fps: 30, hasSound: true, link: null, made: {}, ...values,
});
const key = (t: number, v: number) => ({ t, v, ease: "linear" as const });

describe("looks", () => {
  it("keeps only what differs, and reads it back", () => {
    const look: Look = { ...plainLook, x: 5, mask: plainMask, keys: { scale: [key(0, 1)] } };
    const { look: saved } = regionColumns({ look });
    expect(Object.keys(JSON.parse(String(saved)) as object).sort()).toEqual(["keys", "mask", "x"]);
    expect(toLook(saved)).toEqual(look);
    expect(toRegion({ id: 3, ...regionColumns(region({ look })) } as unknown as Row)).toEqual(region({ id: 3, look }));
  });

  it("shares nothing between regions", () => {
    toLook("{}").keys.x = [key(0, 1)];
    expect(toLook("{}").keys).toEqual({});
  });

  it("sets fixed values for the whole region and keyed ones at a time", () => {
    const fixed = withValue(plainLook, "opacity", 0.5, 3);
    expect([fixed.opacity, fixed.keys]).toEqual([0.5, {}]);
    const keyed = withValue(toggleKey(fixed, "opacity", 1), "opacity", 1, 3);
    expect(valueAt(keyed, "opacity", 1)).toBe(0.5);
    expect(valueAt(keyed, "opacity", 3)).toBe(1);
    expect(lookAt(keyed, 0).opacity).toBe(0.5);
  });

  it("leaves the value of the last key removed", () => {
    const masked = { ...plainLook, mask: plainMask, keys: { "mask.x": [key(1, 0.8)] } };
    const plain = toggleKey(masked, "mask.x", 1);
    expect(plain.keys).toEqual({});
    expect(plain.mask!.x).toBe(0.8);
  });
});

describe("time", () => {
  it("shows the same frames at the same keys after a cut", () => {
    const whole = region({ rate: 2, look: { ...plainLook, keys: { speed: [key(1, 1), key(2, 0.5)] } } });
    const later = region({ rate: 2, start: 12, offset: 6, length: 2, look: whole.look });
    expect(localTime(later, 13)).toBeCloseTo(localTime(whole, 13));
    expect(sourceTime(later, localTime(later, 13), 10)).toBeCloseTo(sourceTime(whole, localTime(whole, 13), 10));
  });

  it("plays backwards from the end", () => {
    const back = region({ offset: 0, look: { ...plainLook, reverse: true } });
    expect(sourceTime(back, localTime(back, 11), 10)).toBeCloseTo(9);
  });

  it("moves keys with the region's rate", () => {
    const look = { ...plainLook, keys: { x: [key(2, 1)] } };
    expect(atRate(region({ look }), 2).keys.x![0]!.t).toBe(1);
  });

  it("knows how long a clip lasts at its speed", () => {
    expect(clipLength(region(), clip())).toBe(10);
    expect(clipLength(region(), clip({ kind: "image" }))).toBeNull();
    expect(clipLength(region({ look: { ...plainLook, keys: { speed: [key(0, 0.5)] } } }), clip())).toBeCloseTo(20);
  });
});

it("cuts to another camera from the cursor on", () => {
  const { changes, added } = cutTo([region()], 12, (look) => ({ ...look, camera: 1 }));
  expect(changes).toEqual([{ id: 1, values: { length: 2, fadeOut: 0 } }]);
  expect(added).toMatchObject([{ start: 12, offset: 4, length: 2, look: { camera: 1 } }]);
});

it("finds a point of a turned and flipped picture on the timeline", () => {
  const timeline = { id: 1, name: "", width: 200, height: 100, fps: 30, background: "", bpm: 120, gain: 1, effects: [] };
  const point = pointOnTimeline({ ...plainLook, angle: 90, flipX: true, x: 10 }, { w: 100, h: 50 }, timeline, { x: 1, y: 0.5 });
  expect(point.x).toBeCloseTo(10);
  expect(point.y).toBeCloseTo(-100);
});

it("sees a timeline inside another", () => {
  const project = {
    clip: () => clip({ kind: "timeline", made: { timelineId: 7 } }), timeline: () => undefined, tracksOf: () => [], regionsOf: (id: number) => (id === 2 ? [region()] : []),
  } satisfies Project;
  expect([isInside(project, 7, 2), isInside(project, 2, 7), isInside(project, 2, 2)]).toEqual([true, false, true]);
});
