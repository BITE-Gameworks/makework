// The topics that come up in a code channel (code/docsTopics.ts): the most used first, fading, and gone at last.
import { beforeEach, expect, it, vi } from "vitest";

const stored = new Map<string, string>();
vi.stubGlobal("localStorage", { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => void stored.set(key, value), removeItem: (key: string) => void stored.delete(key) });
const started = async () => {
  vi.resetModules();
  return import("../../../../src/plugins/builtin/code/docsTopics");
};
let topics: Awaited<ReturnType<typeof started>>;
const use = (...names: string[]) => topics.useTopics("w:1", names.map((name) => ({ key: name.toLowerCase(), name })));
const names = (place = "w:1") => topics.topicsOf(place).map(({ name }) => name);

beforeEach(async () => {
  stored.clear();
  topics = await started();
});

it("come most used first, in each channel by itself", () => {
  use("box");
  use("button");
  use("button");
  expect(topics.topicsOf("w:1")).toEqual([{ key: "button", name: "button", used: 2 }, { key: "box", name: "box", used: 0.97 ** 2 }]);
  expect(topics.topicsOf("w:2")).toEqual([]);
  use();
  expect(names()).toEqual(["button", "box"]);
});

it("fade while others come up, and are forgotten in the end", () => {
  use("box");
  for (let i = 0; i < 45; i++) use("button");
  expect(names()).toEqual(["button", "box"]);
  use("button");
  expect(names()).toEqual(["button"]);
});

it("are 32 at most, without the least used", () => {
  use("box", "box2");
  for (let i = 0; i < 40; i++) use(`topic${i}`);
  expect(names()).toHaveLength(32);
  expect(names()).toContain("topic39");
  expect(names()).not.toContain("topic1");
});

it("keep the name they have in the code", () => {
  const as = (name: string) => topics.useTopics("w:1", [{ key: "button", name }]);
  as("button");
  as("Fl_Button");
  as("button");
  expect(names()).toEqual(["Fl_Button"]);
});

it("are counted once for a line, though the name may come later", () => {
  use("box", "button");
  topics.useTopics("w:1", [{ key: "button", name: "Fl_Button", again: true }]);
  expect(topics.topicsOf("w:1")).toEqual([{ key: "button", name: "Fl_Button", used: 1 }, { key: "box", name: "box", used: 1 }]);
});

it("survive a restart, also where something else was kept", async () => {
  use("button");
  topics = await started();
  expect(names()).toEqual(["button"]);
  stored.set("code.topics.w:3", '{"old":1}');
  expect(names("w:3")).toEqual([]);
});

it("can be forgotten, one or all, and brought back", () => {
  use("box", "button");
  const back = topics.forgetTopics("w:1", "box");
  expect(names()).toEqual(["button"]);
  back();
  expect(names()).toEqual(["box", "button"]);
  topics.forgetTopics("w:1");
  expect(names()).toEqual([]);
});
