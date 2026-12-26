// What the AI Node runs in Docker (docs/ai.md, Docker): llama.cpp's and stable-diffusion.cpp's own images, in the
// build for this computer's cards, and the cards and folders each container is given.
import { createHash } from "node:crypto";
import { cudaVersion, pickBackend, type Backend, type Gpu, type Hardware, reachedBy } from "./hardware";
import type { ContainerPlan } from "./docker";

export const llamaRepo = "ghcr.io/ggml-org/llama.cpp";
export const sdRepo = "ghcr.io/leejet/stable-diffusion.cpp";
// Where the models folder is inside a container, and the port its server listens on there.
export const modelsInside = "/models";
export const portInside = 8080;

// The build of llama.cpp to run in Docker: ROCm images exist there, and CUDA images need a driver for CUDA 12.8.
export function dockerBackend(hardware: Hardware): Backend {
  const backend = pickBackend(hardware, { rocm: hardware.platform === "linux" });
  if (backend === "cuda" && cudaVersion(hardware.cuda) < 12.08) return "vulkan";
  return backend === "metal" ? "cpu" : backend;
}

// The image tag's name for a build: "server-cuda13", "server-rocm", "server-vulkan", or "server" for the processor.
export function llamaVariant(backend: Backend, hardware: Hardware): string {
  if (backend === "cuda") return cudaVersion(hardware.cuda) >= 13 ? "server-cuda13" : "server-cuda12";
  if (backend === "rocm" || backend === "vulkan") return `server-${backend}`;
  return "server";
}

// Images are made every few builds, not for each: the newest one up to the stable build (`b13368`), else the newest.
export function imageBuild(tags: string[], variant: string, stable: string): string | null {
  const limit = Number(stable.slice(1));
  const builds = tags.map((t) => new RegExp(`^${variant}-b(\\d+)$`).exec(t)).filter((m) => !!m).map((m) => Number(m![1]));
  if (!builds.length) return null;
  const upToStable = builds.filter((b) => b <= limit);
  return `b${Math.max(...(upToStable.length ? upToStable : builds))}`;
}

// A token to read a public image with, which the registry gives anyone.
export async function registryToken(repo: string): Promise<string> {
  const auth = await fetch(`https://ghcr.io/token?scope=repository:${repo}:pull`, { signal: AbortSignal.timeout(20_000) });
  if (!auth.ok) throw new Error(`The image registry answered ${auth.status}.`);
  return ((await auth.json()) as { token: string }).token;
}

// The tags of llama.cpp's images that start with `prefix`, from its registry.
// It lists them oldest first, a page at a time, each page naming the next.
export async function registryTags(prefix: string): Promise<string[]> {
  const token = await registryToken("ggml-org/llama.cpp");
  const tags: string[] = [];
  let next: string | null = "/v2/ggml-org/llama.cpp/tags/list?n=1000";
  for (let page = 0; next && page < 100; page++) {
    const response: Response = await fetch(`https://ghcr.io${next}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20_000) });
    if (!response.ok) throw new Error(`The image registry answered ${response.status}.`);
    tags.push(...(((await response.json()) as { tags?: string[] | null }).tags ?? []).filter((t) => t.startsWith(prefix)));
    next = /<([^>]+)>;\s*rel="next"/.exec(response.headers.get("link") ?? "")?.[1] ?? null;
  }
  return tags;
}

// stable-diffusion.cpp's images follow its main branch (no numbered builds): CUDA needs a driver for CUDA 12.6,
// and it makes no ROCm image, so other cards (and a computer without one) take Vulkan.
export function sdImage(hardware: Hardware): { backend: Backend; image: string } {
  const cards = reachedBy(hardware, "vulkan");
  const nvidiaOnly = cards.length > 0 && cards.every((g) => g.vendor === "nvidia");
  return nvidiaOnly && cudaVersion(hardware.cuda) >= 12.06 ? { backend: "cuda", image: `${sdRepo}:master-cuda` } : { backend: "vulkan", image: `${sdRepo}:master-vulkan` };
}

// The cards a container is given, and how: NVIDIA cards by index, others by their device files (ROCm also needs
// /dev/kfd). Vulkan on NVIDIA cards needs the driver's graphics part too.
export function cardAccess(cards: Gpu[], backend: Backend): Pick<ContainerPlan, "nvidia" | "devices" | "env"> {
  const nvidia = cards.filter((g) => g.vendor === "nvidia" && g.index !== undefined).map((g) => g.index!);
  const renders = cards.filter((g) => g.vendor !== "nvidia" && g.render).map((g) => g.render!);
  const devices = backend === "rocm" ? ["/dev/kfd", ...renders] : backend === "vulkan" ? renders : [];
  const env: Record<string, string> = nvidia.length ? { NVIDIA_DRIVER_CAPABILITIES: backend === "vulkan" ? "compute,utility,graphics" : "compute,utility" } : {};
  return { nvidia: backend === "cuda" || backend === "vulkan" ? nvidia : [], devices, env };
}

// The label that marks a container as this AI Node's, by its data folder: another AI Node on the computer has its own.
export const ownLabel = "makework.ai-node";
export const ownTag = (dataDir: string) => createHash("sha256").update(dataDir).digest("hex").slice(0, 10);

// A container's name: the AI Node's and what it serves, in the characters names allow.
export const containerName = (tag: string, serves: string) => `makework-ai-${tag}-${serves.toLowerCase().replace(/[^a-z0-9_.-]+/g, "-")}`.slice(0, 120);

// A model's path in the models folder here, as the container sees it.
export const insidePath = (relativePath: string) => `${modelsInside}/${relativePath.split(/[\\/]/).join("/")}`;
