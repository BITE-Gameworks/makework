import { expect, it } from "vitest";
import { rotatePoint, rotatedSize } from "../../../../src/plugins/builtin/paint/rotation";

it.each([-180, -90, 0, 33, 90, 180])("keeps the canvas center fixed and maps pointer input back at %i degrees", (angle) => {
  const center = { x: 451, y: 283 };
  const pixel = { x: 73.5, y: 369 };
  expect(rotatePoint(center, center, angle)).toEqual(center);
  const mapped = rotatePoint(rotatePoint(pixel, center, angle), center, -angle);
  expect(mapped.x).toBeCloseTo(pixel.x);
  expect(mapped.y).toBeCloseTo(pixel.y);
});

it("fits the rotated bounds of rectangular pictures", () => {
  const bounds = rotatedSize(640, 240, 90);
  expect(bounds.width).toBeCloseTo(240);
  expect(bounds.height).toBeCloseTo(640);
});
