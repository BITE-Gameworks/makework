import { describe, expect, it } from "vitest";
import type { Gpu, Hardware } from "../../src/ainode/hardware";
import { layersProblem, placeLayers, readProgress } from "../../src/ainode/layers";
import { layerName } from "../../src/plugins/builtin/paint/layerSplit";

const gib = 1024 ** 3;
const card = (index: number, memory: number, free: number, more: Partial<Gpu> = {}): Gpu => ({ vendor: "nvidia", name: `Card ${index}`, index, id: String(index), memory: memory * gib, free: free * gib, ...more });
const computer = (gpus: Gpu[], more: Partial<Hardware> = {}): Hardware => ({
  platform: "linux", arch: "x64", gpus, cuda: "12.8", ram: 32 * gib, freeRam: 16 * gib, cpu: { name: "", cores: 8, avx2: true, avx512: false }, freeDisk: null, programs: [], ...more,
});

describe("See-through on the AI Node", () => {
  it("says why a computer can't run it", () => {
    expect(layersProblem(computer([card(0, 24, 20)]))).toBeNull();
    expect(layersProblem(computer([card(0, 8, 8)]))).toMatch(/10 GB/);
    expect(layersProblem(computer([card(0, 24, 20, { off: true })]))).toMatch(/10 GB/);
    expect(layersProblem(computer([card(0, 24, 20)], { platform: "darwin", arch: "arm64" }))).toMatch(/Linux and Windows/);
    expect(layersProblem(computer([card(0, 24, 20)], { cuda: "11.4" }))).toMatch(/driver/);
  });

  it("takes the large card with the most room, and offloads when that is little", () => {
    expect(placeLayers(computer([card(0, 8, 8), card(1, 24, 20)]))).toMatchObject({ gpu: { index: 1 }, offload: false });
    expect(placeLayers(computer([card(1, 24, 12)]))).toMatchObject({ offload: true });
    expect(placeLayers(computer([card(1, 24, 4)]))).toBeNull();
  });

  it("reads progress in pieces and keeps the last other line", () => {
    const heard: unknown[] = [];
    const read = readProgress((p) => heard.push(p));
    read.onText('makework-progress {"stage":"bo');
    read.onText('dy","share":0.2}\nTraceback\nOutOfMemoryError: no room\n');
    expect(heard).toEqual([{ stage: "body", share: 0.2 }]);
    expect(read.last()).toBe("OutOfMemoryError: no room");
  });

  it("names layers for people", () => {
    expect(["eyelash-r", "hairb", "neck"].map(layerName)).toEqual(["Right eyelashes", "Back hair", "Neck"]);
  });
});
