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

  it("keep a picked model that is away, and say so once all sources answered", () => {
    expect(chosen({ picked: { model: "gone" } })).toMatchObject({ label: "gone", detail: "not offered now" });
    expect(chosen({ picked: { model: "small", place: "v/server:s1" } })).toMatchObject({ label: "small", detail: "not offered there now" });
    expect(chosen({ picked: { model: "small", place: "own:a" }, offered: [], asked: false })).toMatchObject({ label: "small", detail: undefined });
  });
});

it("gives back the pick an entry stands for", () => {
  const picks = choices({ picked: { model: "gone" } }).options.map((option) => pickOf(option.value));
  expect(picks).toEqual([
    null, { model: "" }, { model: "gone", place: undefined }, { model: "small", place: "own:a" }, { model: "small", place: "w/node:7" }, { model: "big", place: "own:b" },
  ]);
});

it("keeps the entries that stay the same while sources answer", () => {
  const before = choices({ offered: offered.slice(0, 1) }).options;
  const after = keptOptions(before, choices({ role: "small" }).options);
  expect(after).toEqual(choices({ role: "small" }).options);
  expect(after[2]).toBe(before[2]);
  expect(after[1]).not.toBe(before[1]);
});
