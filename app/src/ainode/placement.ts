// Where a model runs (docs/ai.md, Several graphics cards): spread over every card its llama.cpp build reaches, in
// proportion to what each has free, so their memory adds up. llama.cpp names the cards itself (`--list-devices`), so
// a model's cards are given by those names, whatever runs it (a process here or a container).

const mib = 1024 ** 2;
const gib = 1024 ** 3;
// What llama.cpp itself and the compute buffers take on each card besides the model and its cache.
export const cardOverhead = 0.8 * gib;
// Cards with less free than this take no part: what fits there is less than the buffers they need.
const leastFree = 1.5 * gib;

// A card as llama.cpp lists it: "Vulkan0", "AMD Radeon RX 7600 (RADV NAVI33)", with its memory in bytes.
export interface Device { name: string; label: string; memory: number; free: number }

// "layer": each card holds whole layers and they take turns on every token, which works on any mix of cards.
// "row": the cards share each layer and work on it together, faster on matching cards (CUDA and ROCm builds only).
export type SplitMode = "layer" | "row";

export interface Placement {
  devices: Device[];
  // What each card gets, as a share in llama.cpp's `--tensor-split` (MiB, in the order of `devices`).
  split: number[];
  // Layers on the cards; the rest run on the processor.
  layers: number;
  mode: SplitMode;
}

export interface ModelNeed { fileBytes: number; cacheBytes: number; layers: number }

// The cards in llama.cpp's `--list-devices` output ("  CUDA0: NVIDIA GeForce RTX 3090 (24135 MiB, 23700 MiB free)").
export function parseDevices(output: string): Device[] {
  const devices: Device[] = [];
  for (const line of output.split("\n")) {
    const match = /^\s+([A-Za-z]+\d+): (.*) \((\d+) MiB, (\d+) MiB free\)\s*$/.exec(line);
    if (match) devices.push({ name: match[1], label: match[2], memory: Number(match[3]) * mib, free: Number(match[4]) * mib });
  }
  return devices;
}

export const splitModes = (backend: string): SplitMode[] => (backend === "cuda" || backend === "rocm" ? ["layer", "row"] : ["layer"]);

// Spreads a model over `devices`. `budget`: the graphics memory set aside for AI in all, shared out like the free
// memory, else what's free. Returns null when no card can take part (the model runs on the processor).
export function placeModel(devices: Device[], need: ModelNeed, { budget = null, mode = "layer" }: { budget?: number | null; mode?: SplitMode } = {}): Placement | null {
  const cards = devices.filter((d) => d.free >= leastFree);
  if (!cards.length) return null;
  const free = cards.reduce((sum, d) => sum + d.free, 0);
  const share = budget ? Math.min(1, budget / free) : 1;
  const room = cards.map((d) => d.free * share);
  const total = room.reduce((sum, r) => sum + r, 0);
  const onCards = total - cardOverhead * cards.length;
  const whole = need.fileBytes + need.cacheBytes;
  // The output layer comes on top of the counted ones: "all of them" is one more.
  const layers = !need.layers ? 999
    : whole <= onCards ? need.layers + 1
    : Math.max(0, Math.floor(onCards / (whole / need.layers)));
  if (!layers) return null;
  return { devices: cards, split: room.map((r) => Math.max(1, Math.floor(r / mib))), layers, mode };
}

// llama-server's options for a placement.
export function placementArgs(placement: Placement | null): string[] {
  if (!placement) return ["--device", "none", "-ngl", "0"];
  const args = ["--device", placement.devices.map((d) => d.name).join(","), "-ngl", String(placement.layers)];
  if (placement.devices.length > 1) args.push("--split-mode", placement.mode, "--tensor-split", placement.split.join(","));
  return args;
}
