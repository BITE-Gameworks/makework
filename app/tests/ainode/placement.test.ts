import { describe, expect, it } from "vitest";
import { parseDevices, placeModel, placementArgs, splitModes, type Device } from "../../src/ainode/placement";

const gib = 1024 ** 3;
const mib = 1024 ** 2;
const card = (name: string, freeGib: number): Device => ({ name, label: name, memory: 24 * gib, free: freeGib * gib });

describe("placement", () => {
  it("reads the cards llama.cpp lists", () => {
    const listed = [
      "ggml_vulkan: Found 2 Vulkan devices:",
      "Available devices:",
      "  Vulkan0: AMD Radeon RX 7900 XTX (RADV NAVI31) (24560 MiB, 23000 MiB free)",
      "  Vulkan1: NVIDIA GeForce RTX 3090 (24576 MiB, 1200 MiB free)",
      "",
    ].join("\n");
    expect(parseDevices(listed)).toEqual([
      { name: "Vulkan0", label: "AMD Radeon RX 7900 XTX (RADV NAVI31)", memory: 24560 * mib, free: 23000 * mib },
      { name: "Vulkan1", label: "NVIDIA GeForce RTX 3090", memory: 24576 * mib, free: 1200 * mib },
    ]);
    expect(parseDevices("Available devices:\n")).toEqual([]);
  });

  it("spreads one model over every card, by what each has free", () => {
    const placement = placeModel([card("CUDA0", 20), card("CUDA1", 10)], { fileBytes: 20 * gib, cacheBytes: 2 * gib, layers: 64 });
    expect(placement?.devices.map((d) => d.name)).toEqual(["CUDA0", "CUDA1"]);
    expect(placement?.layers).toBe(65);
    expect(placement?.split).toEqual([20 * 1024, 10 * 1024]);
    expect(placementArgs(placement)).toEqual(["--device", "CUDA0,CUDA1", "-ngl", "65", "--split-mode", "layer", "--tensor-split", "20480,10240"]);
  });

  it("leaves out cards with too little free and keeps the rest of a large model on the processor", () => {
    const placement = placeModel([card("ROCm0", 10), card("ROCm1", 1)], { fileBytes: 30 * gib, cacheBytes: 0, layers: 60 });
    expect(placement?.devices.map((d) => d.name)).toEqual(["ROCm0"]);
    expect(placement?.layers).toBeGreaterThan(10);
    expect(placement?.layers).toBeLessThan(20);
    expect(placementArgs(placement)).toEqual(["--device", "ROCm0", "-ngl", String(placement?.layers)]);
  });

  it("shares a memory budget out like the free memory", () => {
    const placement = placeModel([card("CUDA0", 20), card("CUDA1", 20)], { fileBytes: 30 * gib, cacheBytes: 0, layers: 40 }, { budget: 20 * gib, mode: "row" });
    expect(placement?.split).toEqual([10 * 1024, 10 * 1024]);
    expect(placement?.layers).toBeLessThan(41);
    expect(placementArgs(placement)).toContain("row");
  });

  it("runs on the processor when no card can take part", () => {
    expect(placeModel([], { fileBytes: gib, cacheBytes: 0, layers: 20 })).toBeNull();
    expect(placeModel([card("Vulkan0", 1)], { fileBytes: gib, cacheBytes: 0, layers: 20 })).toBeNull();
    expect(placementArgs(null)).toEqual(["--device", "none", "-ngl", "0"]);
  });

  it("lets llama.cpp count the layers it doesn't know", () => {
    expect(placeModel([card("CUDA0", 20)], { fileBytes: gib, cacheBytes: 0, layers: 0 })?.layers).toBe(999);
  });

  it("offers sharing each layer only where the build has it", () => {
    expect(splitModes("cuda")).toEqual(["layer", "row"]);
    expect(splitModes("rocm")).toEqual(["layer", "row"]);
    expect(splitModes("vulkan")).toEqual(["layer"]);
  });
});
