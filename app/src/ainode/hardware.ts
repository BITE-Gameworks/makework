// What this computer can run (docs/ai.md, Hardware): its graphics cards, memory, CPU and free disk, and for a model
// whether it fits on the graphics card, runs partly on the CPU, or is too large.
import { execFile } from "node:child_process";
import { readdir, readFile, realpath, statfs } from "node:fs/promises";
import { basename } from "node:path";
import { arch, cpus, freemem, platform, totalmem } from "node:os";
import { linuxPrograms, programName, windowsGpus, windowsScript } from "./cardMemory";
import { kvCacheBytes, type GgufInfo } from "./gguf";
import { splitMemory } from "./imagePlacement";

export type GpuVendor = "nvidia" | "amd" | "intel" | "apple" | "other";
// A program on a card, with the graphics memory it holds there.
export interface GpuProcess { pid: number; name: string; memory: number }
export interface Gpu {
  // Names it in the settings: its PCI address, else its name (detectHardware).
  id?: string;
  // Turned off for the AI Node in its settings (AiNodeService.detect).
  off?: boolean;
  // What runs on it, where the system tells.
  programs?: GpuProcess[];
  vendor: GpuVendor;
  name: string;
  memory: number;
  free: number | null;
  // Its PCI address ("0000:0c:00.0"), where the system tells it.
  slot?: string | null;
  // NVIDIA: nvidia-smi's index, which containers are given cards by.
  index?: number;
  // AMD and Intel on Linux: the device programs reach it through ("/dev/dri/renderD128").
  render?: string | null;
  // AMD: its chip ("gfx1102"), which decides whether ROCm builds run on it.
  gfx?: string | null;
}

// The kind of build models run with: each reaches some of the cards.
export type Backend = "cuda" | "rocm" | "vulkan" | "metal" | "cpu";
// A program holding graphics memory, on all cards together.
export interface GpuProgram { name: string; memory: number }
export interface Hardware {
  platform: NodeJS.Platform;
  arch: string;
  gpus: Gpu[];
  // The newest CUDA the NVIDIA driver supports ("13.2"), when there is one.
  cuda: string | null;
  ram: number;
  freeRam: number;
  cpu: { name: string; cores: number; avx2: boolean; avx512: boolean };
  freeDisk: number | null;
  // By memory, the largest first; programs of one name (a browser's processes) together.
  programs: GpuProgram[];
  // Graphics memory set aside for AI, which replaces what's free (AiNodeService.planned).
  aiMemory?: number;
  // The build models run with here (AiNodeService.planned); else the one llama.cpp's releases give this computer.
  backend?: Backend;
}

export type Fit = "gpu" | "partly" | "too-large";

const gib = 1024 ** 3;
// What llama.cpp itself and the compute buffers take besides the model and its cache.
const overhead = 0.8 * gib;

function run(file: string, args: string[], timeout = 5000): Promise<string> {
  return new Promise((resolve) => {
    execFile(file, args, { timeout, windowsHide: true }, (error, stdout) => resolve(error ? "" : String(stdout)));
  });
}

// The programs on each card in `nvidia-smi -q -x`, by the card's PCI address; undefined where the driver doesn't say
// how much they hold (Windows).
export function nvidiaPrograms(xml: string): Map<string, GpuProcess[] | undefined> {
  return new Map([...xml.matchAll(/<gpu id="([^"]+)">([\s\S]*?)<\/gpu>/g)].map(([, id, gpu]) => {
    const blocks = [...gpu!.matchAll(/<process_info>([\s\S]*?)<\/process_info>/g)].map(([, block]) => ({
      pid: Number(/<pid>\s*(\d+)/.exec(block!)?.[1]), command: /<process_name>([^<]*)</.exec(block!)?.[1]?.trim() ?? "",
      mib: Number(/<used_memory>\s*(\d+)\s*MiB/.exec(block!)?.[1]),
    }));
    const told = blocks.filter((p) => p.command && p.mib);
    return [pciSlot(id!), blocks.length && !told.length ? undefined : told.map((p) => ({ pid: p.pid, name: programName(p.command), memory: p.mib * 1024 ** 2 }))];
  }));
}

// Every card's programs by name, a program's processes together.
export function programsOf(gpus: Gpu[]): GpuProgram[] {
  const byName = new Map<string, number>();
  for (const p of gpus.flatMap((g) => g.programs ?? [])) byName.set(p.name, (byName.get(p.name) ?? 0) + p.memory);
  return [...byName].map(([name, memory]) => ({ name, memory })).toSorted((a, b) => b.memory - a.memory);
}

// nvidia-smi writes the PCI domain with eight digits ("00000000:01:00.0"), the kernel with four.
const pciSlot = (busId: string) => busId.toLowerCase().replace(/^0{4}(?=[0-9a-f]{4}:)/, "");

// The cards in `nvidia-smi --query-gpu=index,name,memory.total,memory.free,pci.bus_id`.
export function nvidiaCards(table: string): Gpu[] {
  return table.split("\n").map((line) => line.split(",").map((s) => s.trim())).filter((p) => p.length >= 5 && p[1])
    .map(([index, name, total, free, bus]): Gpu => ({
      vendor: "nvidia", name, memory: Number(total) * 1024 ** 2, free: Number(free) * 1024 ** 2, slot: pciSlot(bus), index: Number(index),
    }));
}

async function nvidia(): Promise<{ gpus: Gpu[]; cuda: string | null }> {
  const gpus = nvidiaCards(await run("nvidia-smi", ["--query-gpu=index,name,memory.total,memory.free,pci.bus_id", "--format=csv,noheader,nounits"]));
  if (!gpus.length) return { gpus, cuda: null };
  const xml = await run("nvidia-smi", ["-q", "-x"]);
  const programs = nvidiaPrograms(xml);
  return { gpus: gpus.map((g) => ({ ...g, programs: programs.get(g.slot ?? "") })), cuda: /<cuda_version>\s*([\d.]+)/.exec(xml)?.[1] ?? null };
}

// The chip a kernel `gfx_target_version` names: 110002 is gfx1102, 90010 is gfx90a (the last part is hexadecimal).
export function gfxName(version: number): string | null {
  if (!version) return null;
  return `gfx${Math.floor(version / 10000)}${Math.floor(version / 100) % 100}${(version % 100).toString(16)}`;
}

// AMD chips by render device number, from the kernel's compute topology (ROCm's own source for them).
async function amdChips(): Promise<Map<number, string>> {
  const chips = new Map<number, string>();
  const root = "/sys/class/kfd/kfd/topology/nodes";
  for (const node of await readdir(root).catch((): string[] => [])) {
    const properties = await readFile(`${root}/${node}/properties`, "utf8").catch(() => "");
    const value = (key: string) => Number(new RegExp(`^${key}\\s+(\\d+)$`, "m").exec(properties)?.[1] ?? 0);
    const gfx = gfxName(value("gfx_target_version"));
    if (gfx && value("drm_render_minor")) chips.set(value("drm_render_minor"), gfx);
  }
  return chips;
}

// The memory of an Intel card on Linux, which the kernel doesn't tell: the size of the largest window into it (the lines
// of /sys/.../resource), all of the card's with resizable BAR on, as Arc cards need.
export const largestWindow = (resource: string) => Math.max(0, ...resource.split("\n").map((line) => {
  const [start, end] = line.split(" ").map(Number);
  return end ? end - start! + 1 : 0;
}));

// AMD and Intel cards on Linux, from the kernel: no tools needed.
async function linuxCards(): Promise<Gpu[]> {
  const cards: Gpu[] = [];
  const names = await readdir("/sys/class/drm").catch((): string[] => []);
  const chips = await amdChips();
  let programs: Map<string, GpuProcess[]> | null = null;
  for (const card of names.filter((n) => /^card\d+$/.test(n))) {
    const dir = `/sys/class/drm/${card}/device`;
    const vendorId = (await readFile(`${dir}/vendor`, "utf8").catch(() => "")).trim();
    const vendor: GpuVendor | null = vendorId === "0x1002" ? "amd" : vendorId === "0x8086" ? "intel" : null;
    if (!vendor) continue;
    let total = Number(await readFile(`${dir}/mem_info_vram_total`, "utf8").catch(() => "0"));
    let used = Number(await readFile(`${dir}/mem_info_vram_used`, "utf8").catch(() => "0"));
    const product = (await readFile(`${dir}/product_name`, "utf8").catch(() => "")).trim();
    const renderNode = (await readdir(`${dir}/drm`).catch((): string[] => [])).find((n) => /^renderD\d+$/.test(n));
    const slot = await realpath(dir).then(basename, () => null);
    programs ??= await linuxPrograms();
    const held = programs.get(slot ?? "") ?? [];
    // Integrated graphics sit on the first bus and share RAM.
    if (vendor === "intel" && slot && !slot.startsWith("0000:00:")) {
      total = largestWindow(await readFile(`${dir}/resource`, "utf8").catch(() => ""));
      used = held.reduce((sum, p) => sum + p.memory, 0);
    }
    cards.push({
      vendor, name: product || (vendor === "amd" ? "AMD graphics" : "Intel graphics"), memory: total, free: total ? Math.max(0, total - used) : null,
      slot, programs: held, render: renderNode ? `/dev/dri/${renderNode}` : null,
      gfx: renderNode && vendor === "amd" ? chips.get(Number(renderNode.slice("renderD".length))) ?? null : null,
    });
  }
  return cards;
}

async function windowsCards(): Promise<Gpu[]> {
  const counted = windowsGpus(await run("powershell", ["-NoProfile", "-Command", windowsScript], 15_000));
  if (counted.length) return counted;
  const out = await run("powershell", ["-NoProfile", "-Command",
    "Get-CimInstance Win32_VideoController | ForEach-Object { \"$($_.Name)|$($_.AdapterRAM)\" }"]);
  return out.split("\n").map((l) => l.trim().split("|")).filter((p) => p[0] && !/nvidia/i.test(p[0])).map(([name, ram]) => ({
    vendor: /amd|radeon/i.test(name) ? "amd" : /intel/i.test(name) ? "intel" : "other",
    name,
    // AdapterRAM stops at 4 GB; the card may have more.
    memory: Number(ram) || 0,
    free: null,
  }));
}

async function cpuFlags(): Promise<{ avx2: boolean; avx512: boolean }> {
  if (platform() !== "linux") return { avx2: arch() === "x64", avx512: false };
  const info = await readFile("/proc/cpuinfo", "utf8").catch(() => "");
  const flags = /^flags\s*:(.*)$/m.exec(info)?.[1] ?? "";
  return { avx2: /\bavx2\b/.test(flags), avx512: /\bavx512f\b/.test(flags) };
}

function withIds(gpus: Gpu[]): Gpu[] {
  const names = gpus.map((g) => g.slot ?? g.name);
  return gpus.map((g, i) => {
    const before = names.slice(0, i).filter((n) => n === names[i]).length;
    return { ...g, id: before ? `${names[i]} #${before + 1}` : names[i]! };
  });
}

export async function detectHardware(dataDir: string): Promise<Hardware> {
  const os = platform();
  const { gpus: nvidiaGpus, cuda } = await nvidia();
  const others = os === "linux" ? await linuxCards() : os === "win32" ? await windowsCards() : [];
  // Apple silicon shares memory with the graphics; macOS lets it use about three quarters.
  const apple: Gpu[] = os === "darwin" && arch() === "arm64"
    ? [{ vendor: "apple", name: "Apple silicon", memory: Math.round(totalmem() * 0.75), free: null }] : [];
  // NVIDIA's tool knows its cards best, except what each program holds on Windows.
  const counted = others.filter((g) => g.vendor === "nvidia");
  const known = nvidiaGpus.map((g) => {
    const at = g.programs ? -1 : counted.findIndex((c) => c.name === g.name);
    return at < 0 ? g : { ...g, programs: counted.splice(at, 1)[0]!.programs };
  });
  const gpus = withIds([...known, ...others.filter((g) => g.vendor !== "nvidia" || !nvidiaGpus.length), ...apple]);
  const disk = await statfs(dataDir).catch(() => null);
  const list = cpus();
  return {
    platform: os,
    arch: arch(),
    gpus,
    cuda,
    ram: totalmem(),
    freeRam: freemem(),
    cpu: { name: list[0]?.model.trim() ?? "", cores: list.length, ...await cpuFlags() },
    freeDisk: disk ? disk.bavail * disk.bsize : null,
    programs: programsOf(gpus),
  };
}

// Cards with this much memory or less are integrated graphics sharing RAM, and count for nothing here. Intel's say
// none on Linux; on Windows other makers' may too (memory 0, unknown), and those count.
const smallCard = 2 * gib;
export const usableCards = (hardware: Hardware) => hardware.gpus.filter((g) =>
  g.vendor === "apple" || g.memory > smallCard || (g.memory === 0 && g.vendor !== "intel"));

// The AMD chips llama.cpp's ROCm image is built for (its .devops/rocm.Dockerfile); older ones run with Vulkan.
export const rocmChips = ["gfx908", "gfx90a", "gfx942", "gfx1030", "gfx1100", "gfx1101", "gfx1102", "gfx1150", "gfx1151", "gfx1200", "gfx1201"];

// The build that reaches every card here (also those turned off, so turning one on needs no other build), so one model can spread over all of them: CUDA when they are all NVIDIA
// cards with a driver for it, ROCm (`rocm`, where such a build is offered) when they are all AMD chips it supports,
// else Vulkan, which runs on any maker's card and on a mix of them.
export function pickBackend(hardware: Hardware, { rocm = false } = {}): Backend {
  if (hardware.platform === "darwin") return hardware.arch === "arm64" ? "metal" : "cpu";
  const cards = usableCards(hardware);
  if (!cards.length) return "cpu";
  if (hardware.cuda && cards.every((g) => g.vendor === "nvidia")) return "cuda";
  if (rocm && cards.every((g) => g.vendor === "amd" && !!g.gfx && rocmChips.includes(g.gfx))) return "rocm";
  return "vulkan";
}

const backendOf = (hardware: Hardware) => hardware.backend ?? pickBackend(hardware);

// The cards a build reaches, for models to run on.
export const cardsFor = (hardware: Hardware, backend: Backend): Gpu[] => reachedBy(hardware, backend).filter((g) => !g.off);

// The same with the cards turned off for the AI Node.
export function reachedBy(hardware: Hardware, backend: Backend): Gpu[] {
  const cards = usableCards(hardware);
  if (backend === "cuda") return cards.filter((g) => g.vendor === "nvidia");
  if (backend === "rocm") return cards.filter((g) => g.vendor === "amd");
  if (backend === "metal") return cards.filter((g) => g.vendor === "apple");
  return backend === "vulkan" ? cards.filter((g) => g.vendor !== "apple") : [];
}

const vendorNames: [RegExp, GpuVendor][] = [[/nvidia|geforce|quadro|tesla/i, "nvidia"], [/\bamd\b|radeon|radv/i, "amd"], [/intel|\barc\b/i, "intel"]];
// The chips Mesa names AMD's cards by, for the kernel's names.
const amdChipNames: Record<string, string> = { gfx1030: "NAVI21", gfx1031: "NAVI22", gfx1032: "NAVI23", gfx1034: "NAVI24", gfx1100: "NAVI31", gfx1101: "NAVI32",
  gfx1102: "NAVI33", gfx1200: "NAVI44", gfx1201: "NAVI48" };

// Which card each device a program lists is: `label` as the driver names it, with its memory where the list says it.
// The surest pairs are taken first, so a card's twin or the integrated graphics doesn't take its place.
export function matchCards(devices: { label: string; memory?: number; free?: number }[], gpus: Gpu[]): (Gpu | null)[] {
  const near = (a: number | undefined, b: number | null) => !!a && !!b && Math.abs(a - b) < Math.max(a, b) * 0.1;
  const pairs = devices.flatMap((device, d) => gpus.map((gpu, g) => {
    const vendor = vendorNames.find(([pattern]) => pattern.test(device.label))?.[1];
    const named = !!gpu.name && device.label.includes(gpu.name);
    const chip = !!gpu.gfx && (device.label.includes(amdChipNames[gpu.gfx] ?? gpu.gfx) || device.label.includes(gpu.gfx));
    const score = vendor && vendor !== gpu.vendor ? 0
      : (named ? 8 : 0) + (chip ? 8 : 0) + (near(device.memory, gpu.memory) ? 4 : 0) + (vendor ? 2 : 0) + (near(device.free, gpu.free) ? 1 : 0);
    return { d, g, score };
  })).filter((p) => p.score).toSorted((a, b) => b.score - a.score || a.d - b.d || a.g - b.g);
  const found: (Gpu | null)[] = devices.map(() => null);
  const taken = new Set<number>();
  for (const { d, g } of pairs) {
    if (found[d] || taken.has(g)) continue;
    found[d] = gpus[g]!;
    taken.add(g);
  }
  return found;
}

// The graphics memory a model can use now: what was set aside for AI, else what the cards its build reaches have free
// together (the desktop and models already running take some), as llama.cpp spreads a model over all of them.
export function graphicsMemory(hardware: Hardware): number {
  if (hardware.aiMemory !== undefined) return hardware.aiMemory;
  return cardsFor(hardware, backendOf(hardware)).reduce((sum, g) => sum + (g.free ?? g.memory), 0);
}

// The hardware as stable-diffusion.cpp sees it: the card with the most free, or all of them where splitting a model
// over them gives it more.
export function forImageModels(hardware: Hardware): Hardware {
  const free = cardsFor(hardware, backendOf(hardware)).map((g) => g.free ?? g.memory);
  const memory = Math.max(0, ...free, free.length > 1 ? splitMemory(free) : 0);
  return { ...hardware, aiMemory: Math.min(memory, hardware.aiMemory ?? memory) };
}

// llama.cpp keeps the cache at 8 bits instead of 16 (cacheTypes). Both keys and values need flash attention for that,
// which CUDA, ROCm and Metal have; elsewhere only the keys are.
const fullCacheQuantized = (hardware: Hardware) => ["cuda", "rocm", "metal"].includes(backendOf(hardware));

export const cacheTypes = (hardware: Hardware): string[] =>
  fullCacheQuantized(hardware) ? ["--cache-type-k", "q8_0", "--cache-type-v", "q8_0"] : ["--cache-type-k", "q8_0"];

// The cache of a model with `context`, at 8 bits (slightly over half of 16) where both halves are quantized.
export function cacheBytes(hardware: Hardware, info: GgufInfo, context: number): number {
  return kvCacheBytes(info, context) * (fullCacheQuantized(hardware) ? 0.53 : 0.77);
}

// What a model of `fileBytes` with a cache of `cacheBytes` takes, on the card and off it.
export const memoryNeed = (fileBytes: number, cacheBytes: number) => fileBytes + cacheBytes + overhead;

// Where a model of `fileBytes` with a cache of `cacheBytes` runs here.
export function fitOf(hardware: Hardware, fileBytes: number, cacheBytes: number): Fit {
  const need = memoryNeed(fileBytes, cacheBytes);
  const vram = graphicsMemory(hardware);
  if (vram && need <= vram) return "gpu";
  // What the card can't take sits in RAM, of which the system keeps some for itself.
  return need <= vram + hardware.ram * 0.8 - 2 * gib ? "partly" : "too-large";
}

// How many of `layers` go to the graphics card when the model doesn't fit there whole.
export function gpuLayers(hardware: Hardware, fileBytes: number, cacheBytes: number, layers: number): number {
  const vram = graphicsMemory(hardware);
  if (!vram || !layers) return 0;
  if (fitOf(hardware, fileBytes, cacheBytes) === "gpu") return layers + 1;
  const perLayer = (fileBytes + cacheBytes) / layers;
  return Math.max(0, Math.floor((vram - overhead) / perLayer));
}

// "13.2" as a number to compare.
export const cudaVersion = (cuda: string | null) => (cuda ? Number(cuda.split(".")[0]) + Number(cuda.split(".")[1] ?? 0) / 100 : 0);

// The llama.cpp build that runs best here, as part of its release asset names.
export function llamaBackend(hardware: Hardware): string {
  if (hardware.platform === "darwin") return hardware.arch === "arm64" ? "macos-arm64" : "macos-x64";
  const os = hardware.platform === "win32" ? "win" : "ubuntu";
  const cpuArch = hardware.arch === "arm64" ? "arm64" : "x64";
  const backend = pickBackend(hardware);
  if (backend === "cuda") {
    // CUDA 13.5 builds need a driver for 13.5 or newer; older drivers take the 12.x build.
    if (cudaVersion(hardware.cuda) >= 13.05) return `${os}-cuda-13.5-${cpuArch}`;
    if (cpuArch === "x64") return `${os}-cuda-${os === "win" ? "12.4" : "12.8"}-x64`;
  }
  if (backend !== "cpu") return `${os}-vulkan-${cpuArch}`;
  return os === "win" ? `win-cpu-${cpuArch}` : cpuArch === "arm64" ? "ubuntu-arm64" : "ubuntu-x64";
}
