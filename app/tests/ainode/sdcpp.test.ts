import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isFp8File, loraNames } from "../../src/ainode/modelFiles";
import { jobShare, sdArgs } from "../../src/ainode/sdcpp";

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

  it("knows FP8 weights by the file's header", async () => {
    const folder = await mkdtemp(join(tmpdir(), "mw-fp8-"));
    const file = async (name: string, dtype: string) => {
      const header = Buffer.from(JSON.stringify({ __metadata__: { format: "pt" }, "a.bias": { dtype: "F16" }, "a.weight": { dtype } }));
      const size = Buffer.alloc(8);
      size.writeBigUInt64LE(BigInt(header.length));
      await writeFile(join(folder, name), Buffer.concat([size, header]));
      return join(folder, name);
    };
    expect(await isFp8File(await file("a.safetensors", "F8_E4M3"))).toBe(true);
    expect(await isFp8File(await file("b.safetensors", "F16"))).toBe(false);
    expect(await isFp8File(await file("c.gguf", "F8_E4M3"))).toBe(false);
    await rm(folder, { recursive: true });
  });

  it("merges LoRAs into 16-bit weights only when asked to widen them", () => {
    expect(sdArgs("127.0.0.1", 1, "/m", null, 14)).not.toContain("--type");
    expect(sdArgs("127.0.0.1", 1, "/m", null, 14, true).slice(-4)).toEqual(["--type", "f16", "--lora-apply-mode", "merge"]);
  });
});
