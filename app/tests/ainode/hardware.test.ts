import { describe, expect, it } from "vitest";
import { cardsFor, fitOf, gfxName, gpuLayers, gpuPrograms, graphicsMemory, llamaBackend, nvidiaCards, oneCard, pickBackend, type Gpu,
  type Hardware } from "../../src/ainode/hardware";
import { assetsFor, serverArgs } from "../../src/ainode/llama";

const gib = 1024 ** 3;
const machine = (over: Partial<Hardware> = {}): Hardware => ({
  platform: "linux", arch: "x64", cuda: "13.2", ram: 32 * gib, freeRam: 20 * gib, freeDisk: 100 * gib,
  cpu: { name: "cpu", cores: 12, avx2: true, avx512: false },
  gpus: [{ vendor: "nvidia", name: "RTX", memory: 8 * gib, free: 7 * gib }], programs: [],
  ...over,
});

describe("hardware", () => {
  it("tells what fits on the graphics card, partly, or not at all", () => {
    expect(fitOf(machine(), 4 * gib, 1 * gib)).toBe("gpu");
    expect(fitOf(machine(), 9 * gib, 1 * gib)).toBe("partly");
    expect(fitOf(machine(), 40 * gib, 1 * gib)).toBe("too-large");
    expect(fitOf(machine({ gpus: [] }), 4 * gib, 1 * gib)).toBe("partly");
  });

  it("puts what fits of a large model on the card", () => {
    expect(gpuLayers(machine(), 4 * gib, gib, 32)).toBe(33);
    const some = gpuLayers(machine(), 12 * gib, 2 * gib, 40);
    expect(some).toBeGreaterThan(10);
    expect(some).toBeLessThan(40);
    expect(gpuLayers(machine({ gpus: [] }), 4 * gib, gib, 32)).toBe(0);
  });

  it("picks the llama.cpp build for the graphics and driver", () => {
    expect(llamaBackend(machine())).toBe("ubuntu-cuda-12.8-x64");
    expect(llamaBackend(machine({ cuda: "13.5" }))).toBe("ubuntu-cuda-13.5-x64");
    expect(llamaBackend(machine({ platform: "win32" }))).toBe("win-cuda-12.4-x64");
    expect(llamaBackend(machine({ gpus: [{ vendor: "amd", name: "RX", memory: 16 * gib, free: null }], cuda: null }))).toBe("ubuntu-vulkan-x64");
    expect(llamaBackend(machine({ gpus: [], cuda: null }))).toBe("ubuntu-x64");
    expect(llamaBackend(machine({ platform: "darwin", arch: "arm64", gpus: [], cuda: null }))).toBe("macos-arm64");
    // A CUDA build would leave an AMD card next to the NVIDIA one unused.
    expect(llamaBackend(machine({ gpus: [nvidiaCard, amdCard("gfx1100")] }))).toBe("ubuntu-vulkan-x64");
  });
});

const nvidiaCard: Gpu = { vendor: "nvidia", name: "RTX", memory: 24 * gib, free: 20 * gib, index: 0 };
const amdCard = (gfx: string, free = 14 * gib): Gpu => ({ vendor: "amd", name: "RX", memory: 16 * gib, free, gfx, render: "/dev/dri/renderD129" });

describe("graphics cards", () => {
  it("picks the build that reaches every card", () => {
    expect(pickBackend(machine({ gpus: [nvidiaCard, { ...nvidiaCard, index: 1 }] }))).toBe("cuda");
    expect(pickBackend(machine({ gpus: [nvidiaCard], cuda: null }))).toBe("vulkan");
    expect(pickBackend(machine({ gpus: [amdCard("gfx1100"), amdCard("gfx1030")], cuda: null }), { rocm: true })).toBe("rocm");
    // Without a ROCm build, or with a chip it isn't built for, AMD cards take Vulkan.
    expect(pickBackend(machine({ gpus: [amdCard("gfx1100")], cuda: null }))).toBe("vulkan");
    expect(pickBackend(machine({ gpus: [amdCard("gfx1100"), amdCard("gfx803")], cuda: null }), { rocm: true })).toBe("vulkan");
    expect(pickBackend(machine({ gpus: [nvidiaCard, amdCard("gfx1100")] }), { rocm: true })).toBe("vulkan");
    expect(pickBackend(machine({ gpus: [] }))).toBe("cpu");
    expect(pickBackend(machine({ platform: "darwin", arch: "arm64", gpus: [{ vendor: "apple", name: "M2", memory: 0, free: null }] }))).toBe("metal");
  });

  it("counts the free memory of every card the build reaches", () => {
    const mixed = machine({ gpus: [nvidiaCard, amdCard("gfx1100")] });
    expect(graphicsMemory(mixed)).toBe(34 * gib);
    expect(graphicsMemory({ ...mixed, backend: "cuda" })).toBe(20 * gib);
    expect(cardsFor(mixed, "rocm")).toHaveLength(1);
    expect(graphicsMemory({ ...mixed, aiMemory: 10 * gib })).toBe(10 * gib);
  });

  it("plans programs that use one card for the one with the most free", () => {
    const two = machine({ gpus: [amdCard("gfx1100", 6 * gib), amdCard("gfx1100", 12 * gib)], cuda: null });
    expect(oneCard(two).aiMemory).toBe(12 * gib);
    expect(oneCard({ ...two, aiMemory: 8 * gib }).aiMemory).toBe(8 * gib);
  });

  it("reads NVIDIA's table of cards", () => {
    expect(nvidiaCards("0, NVIDIA GeForce RTX 4090, 24564, 23000, 00000000:01:00.0\n1, NVIDIA RTX A4000, 16376, 16000, 00000000:41:00.0\n")).toEqual([
      { vendor: "nvidia", name: "NVIDIA GeForce RTX 4090", memory: 24564 * 1024 ** 2, free: 23000 * 1024 ** 2, slot: "0000:01:00.0", index: 0 },
      { vendor: "nvidia", name: "NVIDIA RTX A4000", memory: 16376 * 1024 ** 2, free: 16000 * 1024 ** 2, slot: "0000:41:00.0", index: 1 },
    ]);
  });

  it("names AMD chips from the kernel's version numbers", () => {
    expect(gfxName(110002)).toBe("gfx1102");
    expect(gfxName(90010)).toBe("gfx90a");
    expect(gfxName(90402)).toBe("gfx942");
    expect(gfxName(100300)).toBe("gfx1030");
    expect(gfxName(0)).toBeNull();
  });
});

describe("llama.cpp", () => {
  const names = [
    "cudart-llama-b1-bin-ubuntu-cuda-12.8-x64.tar.gz", "llama-b1-bin-ubuntu-cuda-12.8-x64.tar.gz", "llama-b1-bin-ubuntu-x64.tar.gz",
    "llama-b1-bin-win-cuda-12.4-x64.zip", "cudart-llama-bin-win-cuda-12.4-x64.zip", "llama-b1-bin-win-vulkan-x64.zip",
  ];
  it("takes CUDA builds with their runtime", () => {
    expect(assetsFor(names, "b1", "ubuntu-cuda-12.8-x64")).toEqual(["llama-b1-bin-ubuntu-cuda-12.8-x64.tar.gz", "cudart-llama-b1-bin-ubuntu-cuda-12.8-x64.tar.gz"]);
    expect(assetsFor(names, "b1", "win-cuda-12.4-x64")).toEqual(["llama-b1-bin-win-cuda-12.4-x64.zip", "cudart-llama-bin-win-cuda-12.4-x64.zip"]);
    expect(assetsFor(names, "b1", "ubuntu-x64")).toEqual(["llama-b1-bin-ubuntu-x64.tar.gz"]);
    expect(assetsFor(names, "b1", "ubuntu-rocm-10.0-x64")).toEqual([]);
  });

  it("runs a model with its own settings", () => {
    const args = serverArgs({
      id: "m", files: ["/m/a-00001-of-00002.gguf", "/m/a-00002-of-00002.gguf"], mmproj: "/m/mmproj.gguf", context: 8192, embeddings: false,
      sampling: { temperature: 0.6, topK: 20 }, info: null, size: 4 * gib,
    }, machine(), { host: "127.0.0.1", port: 5000 });
    expect(args).toEqual(expect.arrayContaining(["-m", "/m/a-00001-of-00002.gguf", "--alias", "m", "--port", "5000", "-c", "8192", "--jinja", "--mmproj", "/m/mmproj.gguf", "--temp", "0.6", "--top-k", "20"]));
    expect(args).not.toContain("--top-p");
    // CUDA quantizes keys and values; Vulkan only keys, as values need flash attention.
    expect(args.join(" ")).toContain("--cache-type-k q8_0 --cache-type-v q8_0");
    const vulkan = serverArgs({ id: "m", files: ["/m/a.gguf"], mmproj: null, context: 8192, embeddings: false, sampling: {}, info: null, size: gib },
      machine({ cuda: null, gpus: [{ vendor: "amd", name: "RX", memory: 8 * gib, free: 7 * gib }] }), { host: "127.0.0.1", port: 5000 });
    expect(vulkan.join(" ")).toContain("--cache-type-k q8_0");
    expect(vulkan).not.toContain("--cache-type-v");
  });
});

describe("graphics memory", () => {
  it("plans for the memory set aside for AI instead of what's free", () => {
    expect(fitOf(machine({ gpus: [{ vendor: "nvidia", name: "RTX", memory: 8 * gib, free: 3 * gib }] }), 5 * gib, 0)).toBe("partly");
    expect(fitOf(machine({ gpus: [{ vendor: "nvidia", name: "RTX", memory: 8 * gib, free: 3 * gib }], aiMemory: 7 * gib }), 5 * gib, 0)).toBe("gpu");
  });

  it("names the programs that hold it, a program's processes together", () => {
    const process = (name: string, mib: number) =>
      `<process_info><pid>1</pid><type>G</type><process_name>${name}</process_name><used_memory>${mib} MiB</used_memory></process_info>`;
    const xml = process("/usr/bin/plasmashell", 325) + process("/opt/brave.com/brave/brave --type=gpu-process --x", 400)
      + process("/home/me/My Apps/electron --type=gpu-process", 300) + process("/opt/brave.com/brave/brave --type=renderer", 81)
      + process("C:\\Program Files\\Steam\\steam.exe", 0);
    expect(gpuPrograms(xml)).toEqual([
      { name: "brave", memory: 481 * 1024 ** 2 },
      { name: "plasmashell", memory: 325 * 1024 ** 2 },
      { name: "electron", memory: 300 * 1024 ** 2 },
    ]);
  });
});
