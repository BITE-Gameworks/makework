import { expect, it } from "vitest";
import { shownDecimals } from "../../../../src/plugins/builtin/media/effectSettings";
import { integrate, movedKey, sample, valuesAt, withKeyAt, withoutKeyAt, type Key } from "../../../../src/plugins/builtin/media/keyframes";

const keys: Key[] = [{ t: 0, v: 0, ease: "linear" }, { t: 1, v: 10, ease: "step" }, { t: 2, v: 20, ease: "smooth" }];

it("sets, moves and removes keys, keeping them in order and their easing", () => {
  expect(withKeyAt(keys, 1, 5)[1]).toEqual({ t: 1, v: 5, ease: "step" });
  expect(withKeyAt(keys, 0.5, 5).map((k) => k.t)).toEqual([0, 0.5, 1, 2]);
  expect(movedKey(keys, 0, 1)).toEqual([{ t: 1, v: 0, ease: "linear" }, keys[2]]);
  expect(withoutKeyAt(keys, 2)).toHaveLength(2);
});

it("blends numbers and colors and holds other settings", () => {
  expect(sample(keys, 0.5)).toBe(5);
  expect(sample([{ t: 0, v: "#000000", ease: "linear" }, { t: 1, v: "#ff0000", ease: "linear" }], 0.5)?.toLowerCase()).toMatch(/^#(7f|80)0000$/);
  expect(sample([{ t: 0, v: "Clamp", ease: "linear" }, { t: 1, v: "Repeat", ease: "linear" }], 0.9)).toBe("Clamp");
  expect(valuesAt({ radius: 3, mode: "Soft" }, { radius: [{ t: 0, v: 1, ease: "linear" }, { t: 2, v: 5, ease: "linear" }] }, 1)).toEqual({ radius: 3, mode: "Soft" });
  expect(valuesAt({ radius: 9 }, { radius: [{ t: 0, v: 1, ease: "linear" }] }, 1)).toEqual({ radius: 1 });
});

it("shows as many decimals as a step needs", () => {
  expect([1, 0.5, 0.1, 0.05, 0.001].map((step) => shownDecimals({ step }))).toEqual([0, 1, 1, 2, 3]);
  expect(shownDecimals({ step: 0.01, scale: 100 })).toBe(0);
});

it("adds up how far a changing speed goes", () => {
  const keys = [{ t: 1, v: 1, ease: "linear" as const }, { t: 3, v: 3, ease: "smooth" as const }, { t: 5, v: 1, ease: "linear" as const }];
  expect(integrate(keys, 1)).toBeCloseTo(1);
  expect(integrate(keys, 3)).toBeCloseTo(5);
  expect(integrate(keys, 5)).toBeCloseTo(9);
  expect(integrate(keys, 6)).toBeCloseTo(10);
  expect(integrate(keys, 2)).toBeCloseTo(2.5);
});
