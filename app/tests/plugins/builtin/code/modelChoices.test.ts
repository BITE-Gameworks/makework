// The code view's model picker (plugins/builtin/code/modelChoices.ts): its entries, and the pick each stands for.
import { describe, expect, it } from "vitest";
import { keptOptions, modelChoices, pickOf } from "../../../../src/plugins/builtin/code/modelChoices";

const offered = [
  { model: "small", place: "own:a", from: "My box" },
  { model: "small", place: "w/node:7", from: "gwim" },
  { model: "text-embedding", place: "own:a", from: "My box" },
  { model: "big", place: "own:b", from: "Claude" },
];
const choices = (more: Partial<Parameters<typeof modelChoices>[0]> = {}) =>
  modelChoices({ on: true, picked: { model: "" }, offered, asked: true, role: "big", ...more });
const chosen = (more: Parameters<typeof choices>[0]) => {
  const { value, options } = choices(more);
  return options.find((option) => option.value === value);
};

describe("the entries", () => {
  it("are Off, the Code role with its model, and each chat model at every source", () => {
    expect(choices().options.map((o) => [o.label, o.detail])).toEqual([
      ["Off", undefined], ["Code role (big)", undefined], ["small", "My box"], ["small", "gwim"], ["big", "Claude"],
    ]);
    expect(choices({ role: "" }).options[1].label).toBe("Code role's model");
  });

  it("mark what is used now", () => {
    expect(chosen({ on: false, picked: { model: "small" } })?.label).toBe("Off");
    expect(chosen({})?.label).toBe("Code role (big)");
    expect(chosen({ picked: { model: "small", place: "w/node:7" } })?.detail).toBe("gwim");
    expect(chosen({ picked: { model: "small" } })?.detail).toBe("My box");
  });

  it("leave out a picked model that doesn't respond, which counts as away once all sources were asked", () => {
    for (const picked of [{ model: "gone" }, { model: "small", place: "v/server:s1" }]) {
      expect(chosen({ picked })).toBeUndefined();
      expect(choices({ picked }).options).toEqual(choices().options);
      expect(choices({ picked }).away).toBe(true);
      expect(choices({ picked, asked: false }).away).toBe(false);
      expect(choices({ picked, on: false }).away).toBe(false);
    }
    expect([choices().away, choices({ picked: { model: "small" } }).away]).toEqual([false, false]);
  });
});

it("gives back the pick an entry stands for", () => {
  const picks = choices().options.map((option) => pickOf(option.value));
  expect(picks).toEqual([
    null, { model: "" }, { model: "small", place: "own:a" }, { model: "small", place: "w/node:7" }, { model: "big", place: "own:b" },
  ]);
});

it("keeps the entries that stay the same while sources answer", () => {
  const before = choices({ offered: offered.slice(0, 1) }).options;
  const after = keptOptions(before, choices({ role: "small" }).options);
  expect(after).toEqual(choices({ role: "small" }).options);
  expect(after[2]).toBe(before[2]);
  expect(after[1]).not.toBe(before[1]);
});
