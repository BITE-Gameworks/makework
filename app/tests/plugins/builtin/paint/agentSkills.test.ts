import { describe, expect, it } from "vitest";
import type { ImageModelInfo } from "../../../../src/core/imageGen";
import { sampledWith } from "../../../../src/plugins/builtin/generate/sampling";
import { layerCopy, retouchStrokes } from "../../../../src/plugins/builtin/paint/agentSkills";

describe("paint_generate", () => {
  const model: ImageModelInfo = { id: "base", kind: "checkpoint", baseModel: "SDXL", family: "sdxl", trainedWords: [], steps: 25, cfg: 7 };
  const style: ImageModelInfo = { id: "ink", kind: "lora", baseModel: "Illustrative", family: "sdxl", trainedWords: [] };
  const models = [model, style, { ...style, id: "fast", steps: 4, cfg: 1 }];

  it("uses the first speed-up LoRA's defaults unless overridden", () => {
    const loras = '[{"model":"ink","weight":0.6},{"model":"fast"}]';
    expect(sampledWith({ loras }, models, model, "paint_models")).toEqual({
      loras: [{ model: "ink", weight: 0.6 }, { model: "fast", weight: 1 }], steps: 4, cfgScale: 1,
    });
    expect(sampledWith({ loras, steps: 6, cfg: 2 }, models, model, "paint_models")).toMatchObject({ steps: 6, cfgScale: 2 });
    expect(sampledWith({ loras: "" }, models, model, "paint_models")).toEqual({ loras: undefined, steps: undefined, cfgScale: undefined });
  });

  it("rejects invalid lists, weights, missing LoRAs and incompatible families", () => {
    for (const loras of ["bad", "{}", "[null]", '[{"model":"ink","weight":3}]', '[{"model":"base"}]'])
      expect(() => sampledWith({ loras }, models, model, "paint_models")).toThrow();
    expect(() => sampledWith({ loras: '[{"model":"ink"}]' }, models, { ...model, family: "sd1" }, "paint_models")).toThrow("family");
  });
});

describe("paint_retouch", () => {
  it("reads several strokes and refuses none", () => {
    expect(retouchStrokes("10,10 90,40; 5,5")).toEqual([[{ x: 10, y: 10 }, { x: 90, y: 40 }], [{ x: 5, y: 5 }]]);
    expect(() => retouchStrokes(" ; ")).toThrow("points");
  });
});

describe("paint_copy_layer", () => {
  const source = { width: 1024, height: 512, scale: 1 / 8 };

  it("copies a whole layer by default and puts a crop back at its pixel position", () => {
    expect(layerCopy({}, source).region).toEqual({ x: 0, y: 0, w: 128, h: 64 });
    const { region } = layerCopy({ x: 42, y: 7, width: 20, height: 30 }, source);
    expect(region).toEqual({ x: 42, y: 7, w: 20, h: 30 });
    const copy = { width: region.w, height: region.h, scale: 1 };
    expect(layerCopy({ to_x: 42, to_y: 7 }, copy, source)).toMatchObject({ at: { x: 42, y: 7 }, cut: false });
    expect(layerCopy({ to_x: -5 }, copy, source).cut).toBe(true);
  });

  it("refuses invalid regions and placements that would create empty layers", () => {
    expect(() => layerCopy({ x: 120, width: 10 }, source)).toThrow("fit");
    expect(() => layerCopy({ to_y: 64 }, source, source)).toThrow("outside");
  });
});
