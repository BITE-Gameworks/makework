import { describe, expect, it } from "vitest";
import { promptOf, sizeFor } from "../../../../src/plugins/builtin/bots/imagebot";

describe("Image-bot", () => {
  it("reads the shape and seed out of a prompt", () => {
    expect(promptOf("<@12> a fox in the snow --wide --seed 42")).toEqual({ prompt: "a fox in the snow", shape: "wide", seed: 42 });
    expect(promptOf("  a lighthouse  ")).toEqual({ prompt: "a lighthouse", shape: "square", seed: null });
  });

  it("makes pictures at the model's own area, in the shape asked for", () => {
    expect(sizeFor("sd1", "square")).toEqual({ width: 512, height: 512 });
    expect(sizeFor("sdxl", "wide")).toEqual({ width: 1344, height: 768 });
    expect(sizeFor("sdxl", "tall")).toEqual({ width: 768, height: 1344 });
  });
});
