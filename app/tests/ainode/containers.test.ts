import { describe, expect, it } from "vitest";
import { cardAccess, containerName, dockerBackend, imageBuild, insidePath, llamaVariant, sdImage } from "../../src/ainode/containers";
import { createBody, splitImage, type ContainerPlan } from "../../src/ainode/docker";
import type { Gpu, Hardware } from "../../src/ainode/hardware";

const gib = 1024 ** 3;
const nvidia = (index: number): Gpu => ({ vendor: "nvidia", name: "RTX", memory: 24 * gib, free: 20 * gib, index });
const amd = (gfx: string, render: string): Gpu => ({ vendor: "amd", name: "RX", memory: 16 * gib, free: 14 * gib, gfx, render });
const server = (gpus: Gpu[], cuda: string | null = null): Hardware => ({
  platform: "linux", arch: "x64", cuda, ram: 128 * gib, freeRam: 100 * gib, freeDisk: 500 * gib,
  cpu: { name: "cpu", cores: 64, avx2: true, avx512: true }, gpus, programs: [],
});

describe("Docker images", () => {
  it("takes the image for the cards and driver", () => {
    expect(dockerBackend(server([nvidia(0), nvidia(1)], "13.0"))).toBe("cuda");
    expect(llamaVariant("cuda", server([nvidia(0)], "13.0"))).toBe("server-cuda13");
    expect(llamaVariant("cuda", server([nvidia(0)], "12.9"))).toBe("server-cuda12");
    // The CUDA images need a driver for CUDA 12.8.
    expect(dockerBackend(server([nvidia(0)], "12.4"))).toBe("vulkan");
    expect(dockerBackend(server([amd("gfx1100", "/dev/dri/renderD128"), amd("gfx90a", "/dev/dri/renderD129")]))).toBe("rocm");
    expect(dockerBackend(server([amd("gfx906", "/dev/dri/renderD128")]))).toBe("vulkan");
    expect(dockerBackend(server([nvidia(0), amd("gfx1100", "/dev/dri/renderD129")], "13.0"))).toBe("vulkan");
    expect(llamaVariant("cpu", server([]))).toBe("server");
  });

  it("pins the newest image made up to the stable build", () => {
    const tags = ["server-vulkan-b13300", "server-vulkan-b13360", "server-vulkan-b13449", "server-vulkan", "server-rocm-b13368", "server-vulkan-b9"];
    expect(imageBuild(tags, "server-vulkan", "b13368")).toBe("b13360");
    expect(imageBuild(tags, "server-vulkan", "b5")).toBe("b13449");
    expect(imageBuild(tags, "server-cuda12", "b13368")).toBeNull();
  });

  it("runs image models on CUDA only when every card is NVIDIA's", () => {
    expect(sdImage(server([nvidia(0)], "12.8")).image).toMatch(/master-cuda$/);
    expect(sdImage(server([nvidia(0), amd("gfx1100", "/dev/dri/renderD129")], "12.8")).image).toMatch(/master-vulkan$/);
    expect(sdImage(server([amd("gfx1100", "/dev/dri/renderD128")])).backend).toBe("vulkan");
  });

  it("gives a container the cards its build reaches", () => {
    expect(cardAccess([nvidia(0), nvidia(2)], "cuda")).toEqual({ nvidia: [0, 2], devices: [], env: { NVIDIA_DRIVER_CAPABILITIES: "compute,utility" } });
    expect(cardAccess([amd("gfx1100", "/dev/dri/renderD128")], "rocm")).toEqual({ nvidia: [], devices: ["/dev/kfd", "/dev/dri/renderD128"], env: {} });
    expect(cardAccess([nvidia(0), amd("gfx1100", "/dev/dri/renderD129")], "vulkan")).toEqual({
      nvidia: [0], devices: ["/dev/dri/renderD129"], env: { NVIDIA_DRIVER_CAPABILITIES: "compute,utility,graphics" },
    });
  });

  it("names containers and model paths inside them", () => {
    expect(containerName("abc", "bartowski/Qwen3 8B:Q4")).toBe("makework-ai-abc-bartowski-qwen3-8b-q4");
    expect(insidePath("repo--name\\model.gguf")).toBe("/models/repo--name/model.gguf");
    expect(splitImage("ghcr.io/ggml-org/llama.cpp:server-b1")).toEqual({ repo: "ghcr.io/ggml-org/llama.cpp", tag: "server-b1" });
    expect(splitImage("localhost:5000/llama")).toEqual({ repo: "localhost:5000/llama", tag: "latest" });
  });
});

describe("container requests", () => {
  const plan: ContainerPlan = {
    name: "makework-ai-abc-m", image: "llama:server", cmd: ["-m", "/models/a.gguf"], env: { A: "1" }, labels: { "makework.ai-node": "abc" },
    mounts: [["/srv/models", "/models"]], nvidia: [1], devices: ["/dev/dri/renderD128"], port: 41000, containerPort: 8080,
  };

  it("mounts models read-only and publishes only on this computer", () => {
    const body = createBody(plan, "docker", ["105"]);
    expect(body).toMatchObject({
      Image: "llama:server", Cmd: ["-m", "/models/a.gguf"], Env: ["A=1"], Labels: { "makework.ai-node": "abc" }, ExposedPorts: { "8080/tcp": {} },
      HostConfig: {
        Binds: ["/srv/models:/models:ro"],
        PortBindings: { "8080/tcp": [{ HostIp: "127.0.0.1", HostPort: "41000" }] },
        Devices: [{ PathOnHost: "/dev/dri/renderD128", PathInContainer: "/dev/dri/renderD128", CgroupPermissions: "rwm" }],
        DeviceRequests: [{ Driver: "nvidia", DeviceIDs: ["1"], Capabilities: [["gpu"]] }],
        GroupAdd: ["105"],
        SecurityOpt: ["label=disable"],
      },
    });
    expect(JSON.stringify(body)).not.toMatch(/Privileged|seccomp/);
  });

  it("adds no groups for Podman and no port when there is none", () => {
    const body = createBody({ ...plan, port: null, nvidia: [] }, "podman", ["105"]) as { HostConfig: Record<string, unknown> };
    expect(body.HostConfig.GroupAdd).toEqual([]);
    expect(body.HostConfig.PortBindings).toBeUndefined();
    expect(body.HostConfig.DeviceRequests).toBeUndefined();
  });
});
