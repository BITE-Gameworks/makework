import { describe, expect, it } from "vitest";
import { earlierPrompts, savedPrompts } from "../../../../src/plugins/builtin/generate/promptHistory";

const entry = (prompt: string, negative = "") => ({ prompt, negative, model: "m" });

describe("kept prompts", () => {
  it("keep the newest earlier ones, each once", () => {
    for (let i = 0; i < 60; i++) earlierPrompts.add(entry(`p${i}`));
    earlierPrompts.add(entry("p30"));
    expect(earlierPrompts.list()).toHaveLength(50);
    expect(earlierPrompts.list()[0].prompt).toBe("p30");
    expect(earlierPrompts.list().filter((p) => p.prompt === "p30")).toHaveLength(1);
  });

  it("stay saved when the earlier ones are deleted, until deleted themselves", () => {
    savedPrompts.add(entry("a frog", "blurry"));
    earlierPrompts.clear();
    expect(savedPrompts.has(entry("a frog", "blurry"))).toBe(true);
    expect(savedPrompts.has(entry("a frog"))).toBe(false);
    savedPrompts.remove(savedPrompts.list()[0]);
    expect(savedPrompts.list()).toEqual([]);
  });
});
