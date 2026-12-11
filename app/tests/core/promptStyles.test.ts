import { describe, expect, it } from "vitest";
import { promptStyleOf, promptWriterInstructions } from "../../src/core/promptStyles";

describe("prompt styles", () => {
  it("goes by the base model before the family, and by the name for anime merges", () => {
    expect(promptStyleOf("sdxl", "Pony").id).toBe("pony");
    expect(promptStyleOf("sdxl", "Illustrious").id).toBe("illustrious");
    expect(promptStyleOf("sdxl", "SDXL 1.0", "juggernautXL").id).toBe("sdxl");
    expect(promptStyleOf("sd1", "SD 1.5", "anything-v5").tags).toBe(true);
    expect(promptStyleOf("flux1", "Flux.1 D").tags).toBe(false);
  });

  it("tells the writer to leave the negative prompt out for models that ignore it", () => {
    expect(promptWriterInstructions(promptStyleOf("flux1"), "flux")).toContain("leave the negative prompt empty");
    expect(promptWriterInstructions(promptStyleOf("sdxl", "Pony"), "pony")).toContain("score_9");
  });
});
