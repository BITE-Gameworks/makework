// What this computer can run (docs/ai.md, Hardware): its graphics cards, memory, CPU and free disk, and for a model
// whether it fits on the graphics card, runs partly on the CPU, or is too large.
import { execFile } from "node:child_process";
import { readdir, readFile, statfs } from "node:fs/promises";
import { arch, cpus, freemem, platform, totalmem } from "node:os";
import { kvCacheBytes, type GgufInfo } from "./gguf";

export type GpuVendor = "nvidia" | "amd" | "intel" | "apple" | "other";
export interface Gpu { vendor: GpuVendor; name: string; memory: number; free: number | null }
// A program holding graphics memory, as far as the driver tells (NVIDIA only).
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
}

export type Fit = "gpu" | "partly" | "too-large";

const gib = 1024 ** 3;
// What llama.cpp itself and the compute buffers take besides the model and its cache.
const overhead = 0.8 * gib;

function run(file: string, args: string[]): Promise<string> {
  return new Promise((resolve) => {
    execFile(file, args, { timeout: 5000, windowsHide: true }, (error, stdout) => resolve(error ? "" : String(stdout)));
  });
}

// "/opt/brave.com/brave/brave --type=gpu-process ..." is "brave"; paths may hold spaces.
const programName = (command: string) => command.replace(/\s+--.*$/, "").split(/[\\/]/).pop()!.replace(/\.exe$/i, "") || command;

// The programs in `nvidia-smi -q -x`.
export function gpuPrograms(xml: string): GpuProgram[] {
  const byName = new Map<string, number>();
  for (const [, block] of xml.matchAll(/<process_info>([\s\S]*?)<\/process_info>/g)) {
    const command = /<process_name>([^<]*)</.exec(block)?.[1]?.trim() ?? "";
    const mib = Number(/<used_memory>\s*(\d+)\s*MiB/.exec(block)?.[1]);
    if (!command || !mib) continue;
    const name = programName(command);
    byName.set(name, (byName.get(name) ?? 0) + mib * 1024 ** 2);
  }
  return [...byName].map(([name, memory]) => ({ name, memory })).toSorted((a, b) => b.memory - a.memory);
}

async function nvidia(): Promise<{ gpus: Gpu[]; cuda: string | null; programs: GpuProgram[] }> {
  const table = await run("nvidia-smi", ["--query-gpu=name,memory.total,memory.free", "--format=csv,noheader,nounits"]);
  const gpus = table.split("\n").map((line) => line.split(",").map((s) => s.trim())).filter((p) => p.length >= 3 && p[0])
    .map(([name, total, free]): Gpu => ({ vendor: "nvidia", name, memory: Number(total) * 1024 ** 2, free: Number(free) * 1024 ** 2 }));
  if (!gpus.length) return { gpus, cuda: null, programs: [] };
  const xml = await run("nvidia-smi", ["-q", "-x"]);
  return { gpus, cuda: /<cuda_version>\s*([\d.]+)/.exec(xml)?.[1] ?? null, programs: gpuPrograms(xml) };
}

// AMD and Intel cards on Linux, from the kernel: no tools needed.
async function linuxCards(): Promise<Gpu[]> {
  const cards: Gpu[] = [];
  const names = await readdir("/sys/class/drm").catch((): string[] => []);
  for (const card of names.filter((n) => /^card\d+$/.test(n))) {
    const dir = `/sys/class/drm/${card}/device`;
    const vendorId = (await readFile(`${dir}/vendor`, "utf8").catch(() => "")).trim();
    const vendor: GpuVendor | null = vendorId === "0x1002" ? "amd" : vendorId === "0x8086" ? "intel" : null;
    if (!vendor) continue;
    const total = Number(await readFile(`${dir}/mem_info_vram_total`, "utf8").catch(() => "0"));
    const used = Number(await readFile(`${dir}/mem_info_vram_used`, "utf8").catch(() => "0"));
    const product = (await readFile(`${dir}/product_name`, "utf8").catch(() => "")).trim();
    cards.push({ vendor, name: product || (vendor === "amd" ? "AMD graphics" : "Intel graphics"), memory: total, free: total ? total - used : null });
  }
  return cards;
}

async function windowsCards(): Promise<Gpu[]> {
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

export async function detectHardware(dataDir: string): Promise<Hardware> {
  const os = platform();
  const { gpus: nvidiaGpus, cuda, programs } = await nvidia();
  const others = os === "linux" ? await linuxCards() : os === "win32" ? await windowsCards() : [];
  // Apple silicon shares memory with the graphics; macOS lets it use about three quarters.
  const apple: Gpu[] = os === "darwin" && arch() === "arm64"
    ? [{ vendor: "apple", name: "Apple silicon", memory: Math.round(totalmem() * 0.75), free: null }] : [];
  const disk = await statfs(dataDir).catch(() => null);
  const list = cpus();
  return {
    platform: os,
    arch: arch(),
    gpus: [...nvidiaGpus, ...others, ...apple],
    cuda,
    ram: totalmem(),
    freeRam: freemem(),
    cpu: { name: list[0]?.model.trim() ?? "", cores: list.length, ...await cpuFlags() },
    freeDisk: disk ? disk.bavail * disk.bsize : null,
    programs,
  };
}

// The graphics memory a model can use now: what was set aside for AI, else what the cards of the largest card's kind have free (the desktop and
// models already running take some), as llama.cpp splits a model across cards of one kind. Integrated Intel
// graphics share RAM and count for nothing here.
export function graphicsMemory(hardware: Hardware): number {
  if (hardware.aiMemory !== undefined) return hardware.aiMemory;
  const usable = hardware.gpus.filter((g) => g.vendor !== "intel" || g.memory > 2 * gib);
  const best = usable.reduce<Gpu | null>((a, g) => (!a || g.memory > a.memory ? g : a), null);
  if (!best) return 0;
  const sameKind = usable.filter((g) => g.vendor === best.vendor);
  return sameKind.reduce((sum, g) => sum + (g.free ?? g.memory), 0);
}

// llama.cpp keeps the cache at 8 bits instead of 16 (cacheTypes). Both keys and values need flash attention for that,
// which CUDA and Metal always have; elsewhere only the keys are.
const fullCacheQuantized = (hardware: Hardware) => hardware.platform === "darwin" || (hardware.gpus.some((g) => g.vendor === "nvidia") && !!hardware.cuda);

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

// The llama.cpp build that runs best here, as part of its release asset names.
export function llamaBackend(hardware: Hardware): string {
  const vendors = new Set(hardware.gpus.map((g) => g.vendor));
  if (hardware.platform === "darwin") return hardware.arch === "arm64" ? "macos-arm64" : "macos-x64";
  const os = hardware.platform === "win32" ? "win" : "ubuntu";
  const cpuArch = hardware.arch === "arm64" ? "arm64" : "x64";
  if (vendors.has("nvidia") && hardware.cuda) {
    const major = Number(hardware.cuda.split(".")[0]);
    const minor = Number(hardware.cuda.split(".")[1] ?? 0);
    // CUDA 13.5 builds need a driver for 13.5 or newer; older drivers take the 12.x build.
    if (major > 13 || (major === 13 && minor >= 5)) return `${os}-cuda-13.5-${cpuArch}`;
    if (cpuArch === "x64") return `${os}-cuda-${os === "win" ? "12.4" : "12.8"}-x64`;
  }
  if (vendors.has("amd") || vendors.has("intel") || vendors.has("nvidia")) return `${os}-vulkan-${cpuArch}`;
  return os === "win" ? `win-cpu-${cpuArch}` : cpuArch === "arm64" ? "ubuntu-arm64" : "ubuntu-x64";
}
