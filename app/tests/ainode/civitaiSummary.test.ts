import { describe, expect, it } from "vitest";
import { summarize } from "../../src/ainode/civitai";

const file = { name: "m.safetensors", sizeKB: 2_000_000, downloadUrl: "https://civitai.com/api/download/models/1", type: "Model", metadata: { format: "SafeTensor" } };
const version = (id: number, baseModel: string, nsfwLevel = 1) => ({
  id, modelId: 9, name: `v${id}`, baseModel, nsfwLevel, files: [file],
  images: [{ url: "https://image.civitai.com/x/original=true/a.jpeg", nsfwLevel, type: "image" }],
});

describe("Civitai summaries", () => {
  it("lists versions that run here first, says why the others don't, and hides adult ones unless asked", () => {
    const raw = { id: 9, name: "M", type: "Checkpoint", modelVersions: [version(1, "Wan Video 14B t2v"), version(2, "SDXL 1.0", 8), version(3, "SD 1.5")] };
    const safe = summarize(raw, false)!;
    expect(safe.versions.map((v) => [v.id, v.family, v.unsupported])).toEqual([[3, "sd1", null], [1, null, "Wan Video 14B t2v models don't run on the AI Node yet."]]);
    expect(safe.image).toBe("https://image.civitai.com/x/width=320/a.jpeg");
    expect(summarize(raw, true)!.versions.map((v) => v.id)).toEqual([2, 3, 1]);
  });

  it("leaves out kinds of model the AI Node doesn't take", () => {
    expect(summarize({ id: 2, name: "E", type: "TextualInversion", modelVersions: [version(1, "SD 1.5")] }, true)).toBeNull();
  });
});
