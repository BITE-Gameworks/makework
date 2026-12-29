import { expect, it } from "vitest";
import { movingIn, type Region, type TransitionType } from "../../../../src/plugins/builtin/video/model";

const region = (type: TransitionType) => ({ start: 5, length: 5, look: { transition: { type, length: 1 } } }) as unknown as Region;

it("says while a transition still moves a region to its place", () => {
  expect([5, 5.9, 6].map((time) => movingIn(region("push-left"), time))).toEqual([true, true, false]);
  expect(movingIn(region("zoom"), 5.5)).toBe(true);
  expect(movingIn(region("dissolve"), 5.5)).toBe(false);
});
