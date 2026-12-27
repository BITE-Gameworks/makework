import { describe, expect, it } from "vitest";
import { familySide, generationSize } from "../../../../src/core/imageSizes";
import { otherVersion, ownSampling, progressOfJobs } from "../../../../src/plugins/builtin/generate/sampling";
import { workRegion } from "../../../../src/plugins/builtin/paint/generate";

describe("image generation in paint", () => {
  it("makes pictures at the model's area, in its steps, keeping the shape", () => {
    expect(generationSize(1000, 1000, familySide("sd1"))).toEqual({ width: 512, height: 512 });
    expect(generationSize(1920, 1080, familySide("sdxl"))).toEqual({ width: 1344, height: 768 });
    expect(generationSize(100, 4000, familySide(null))).toEqual({ width: 256, height: 2048 });
  });

  it("counts progress over all the pictures asked for", () => {
    expect(progressOfJobs({ stage: "sampling", share: 0.5 }, [0.5, 0, 0, 0]).share).toBe(0.125);
    expect(progressOfJobs({ stage: "queued", share: null }, [1, 1, 0, 0]).share).toBe(0.5);
    expect(progressOfJobs({ stage: "queued", share: null }, [0, 0, 0, 0]).share).toBeNull();
  });

  it("takes few steps with a LoRA that speeds the model up, and tells when it is for another version", () => {
    const model = { id: "edit", kind: "checkpoint" as const, baseModel: "Qwen", family: "qwen-image-edit", version: "qwen-image-edit-2511", edit: true, trainedWords: [], steps: 20, cfg: 4 };
    const lora = { ...model, id: "lightning", kind: "lora" as const, version: "qwen-image-edit", steps: 4, cfg: 1 };
    expect(ownSampling(model, [])).toEqual({ steps: 20, cfg: 4, fromLora: false });
    expect(ownSampling(model, [lora])).toEqual({ steps: 4, cfg: 1, fromLora: true });
    expect(ownSampling(model, [{ ...lora, family: "sdxl" }]).fromLora).toBe(false);
    expect(otherVersion(lora, model)).toBe(true);
    expect(otherVersion({ ...lora, version: model.version }, model)).toBe(false);
  });

  it("gives a masked part room around it, inside the picture", () => {
    expect(workRegion({ x: 100, y: 100, w: 200, h: 100 }, 1000, 1000)).toEqual({ x: 50, y: 50, w: 300, h: 200 });
    expect(workRegion({ x: 0, y: 0, w: 40, h: 40 }, 60, 60)).toEqual({ x: 0, y: 0, w: 60, h: 60 });
  });
});
