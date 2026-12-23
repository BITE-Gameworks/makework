import { describe, expect, it } from "vitest";
import { loraNames } from "../../src/ainode/modelFiles";
import { jobShare } from "../../src/ainode/sdcpp";

describe("an image job's progress", () => {
  it("only grows, over every file loaded and picture made", () => {
    const share = jobShare(2);
    const steps = [
      { stage: "loading", completed: 5, total: 10 }, { stage: "loading", completed: 10, total: 10 }, { stage: "loading", completed: 1, total: 10 },
      { stage: "conditioning" }, { stage: "sampling", pass: 1, completed: 10, total: 20 }, { stage: "sampling", pass: 1, completed: 20, total: 20 },
      { stage: "sampling", pass: 2, completed: 1, total: 20 }, { stage: "sampling", pass: 2, completed: 20, total: 20 },
      { stage: "vae_decode", pass: 2, completed: 1, total: 2 },
    ].map(share);
    expect(steps).toEqual(steps.toSorted((a, b) => a - b));
    expect(steps[4]).toBeLessThan(0.5);
    expect(steps[5]).toBeLessThan(0.6);
    expect(steps.at(-1)).toBeGreaterThan(0.95);
    expect(steps.at(-1)).toBeLessThan(1);
  });
});

describe("model files", () => {
  it("knows a LoRA by its tensors", () => {
    expect(loraNames(["blocks.0.attn.lora_down.weight", "blocks.0.attn.lora_up.weight", "blocks.0.attn.alpha"])).toBe(true);
    expect(loraNames(["blocks.0.attn.weight", "blocks.0.attn.lora_up.weight"])).toBe(false);
    expect(loraNames([])).toBe(false);
  });
});
