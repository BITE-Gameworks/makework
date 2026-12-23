import { describe, expect, it } from "vitest";
import { cardUses, drmClient, windowsGpus } from "../../src/ainode/cardMemory";
import type { Gpu } from "../../src/ainode/hardware";

const gib = 1024 ** 3;
const isApp = (name: string) => name === "makework";
const gpu = (over: Partial<Gpu>): Gpu => ({ vendor: "amd", name: "RX", id: "a", memory: 16 * gib, free: 6 * gib, ...over });

describe("what holds a card's memory", () => {
  it("reads AMD and Intel programs from the Linux kernel", () => {
    const amd = "pos:\t0\ndrm-driver:\tamdgpu\ndrm-client-id:\t42\ndrm-pdev:\t0000:0c:00.0\ndrm-total-vram:\t900 KiB\ndrm-memory-vram:\t800 KiB\ndrm-memory-gtt:\t70 KiB\n";
    expect(drmClient(amd)).toEqual({ slot: "0000:0c:00.0", client: "42", memory: 800 * 1024 });
    const intel = "drm-driver:\txe\ndrm-client-id:\t7\ndrm-pdev:\t0000:03:00.0\ndrm-total-system:\t5 MiB\ndrm-total-vram0:\t300 MiB\ndrm-resident-vram0:\t200 MiB\n";
    expect(drmClient(intel)?.memory).toBe(200 * 1024 ** 2);
    expect(drmClient("pos:\t0\nflags:\t02\n")).toBeNull();
  });

  it("reads Windows' counters for any maker's cards", () => {
    const printed = [
      "card|54321|4098|17163091968|AMD Radeon RX 7800 XT", "card|999|4098|1|A card that is gone", "card|77|5140|0|Microsoft Basic Render Driver",
      "used|luid_0x00000000_0x0000D431_phys_0|3221225472", "used|luid_0x00000000_0x0000004D_phys_0|0",
      "program|pid_100_luid_0x00000000_0x0000D431_phys_0|2147483648|llama-server", "program|pid_200_luid_0x00000000_0x0000D431_phys_0|1073741824|dwm",
    ].join("\r\n");
    expect(windowsGpus(printed)).toEqual([{ vendor: "amd", name: "AMD Radeon RX 7800 XT", memory: 17163091968, free: 17163091968 - 3 * gib,
      programs: [{ pid: 100, name: "llama-server", memory: 2 * gib }, { pid: 200, name: "dwm", memory: gib }] }]);
    expect(windowsGpus("")).toEqual([]);
  });

  it("splits it into models, MakeWork and the rest", () => {
    const programs = [{ pid: 1, name: "sd-server", memory: 7 * gib }, { pid: 2, name: "makework", memory: gib }, { pid: 3, name: "brave", memory: gib }];
    const uses = cardUses(gpu({ programs }), [{ label: "qwen", pid: 1, estimate: {} }], isApp);
    expect(uses.map((u) => [u.kind, u.label, u.memory / gib])).toEqual([["model", "qwen", 7], ["app", "MakeWork", 1], ["other", "brave", 1], ["other", "The system and the driver", 1]]);
  });

  it("reckons a model's part where programs aren't told, never more than is taken", () => {
    const uses = cardUses(gpu({}), [{ label: "qwen", pid: 1, estimate: { a: 7 * gib } }], isApp);
    expect(uses.map((u) => [u.label, u.memory / gib, !!u.estimated])).toEqual([["qwen", 7, true], ["Other programs", 3, false]]);
    expect(cardUses(gpu({ free: 14 * gib }), [{ label: "qwen", pid: 1, estimate: { a: 7 * gib } }], isApp).map((u) => u.memory / gib)).toEqual([2]);
    expect(cardUses(gpu({ free: null }), [{ label: "qwen", pid: 1, estimate: { a: 7 * gib } }], isApp)).toHaveLength(1);
  });
});
