// What holds each graphics card's memory (docs/ai.md, What uses the cards): the programs on it as the system tells,
// and of those the AI Node's own models, MakeWork and the rest. NVIDIA's driver says it itself; on Linux the kernel does
// for AMD and Intel cards; Windows counts it for any maker's.
import { readdir, readFile, readlink } from "node:fs/promises";
import type { Gpu, GpuProcess, GpuVendor } from "./hardware";

const kib = 1024;
const units: Record<string, number> = { "": 1, KiB: kib, MiB: kib ** 2, GiB: kib ** 3 };

// "/opt/brave.com/brave/brave --type=gpu-process ..." is "brave"; paths may hold spaces.
export const programName = (command: string) => command.replace(/\s+--.*$/, "").split(/[\\/]/).pop()!.replace(/\.exe$/i, "") || command;

// The graphics memory one open file of a card holds, from /proc/<pid>/fdinfo (the kernel's "DRM client usage stats").
// Drivers name a card's own memory differently: "vram" on AMD, "vram0" and "local0" on Intel.
export function drmClient(fdinfo: string): { slot: string; client: string; memory: number } | null {
  const slot = /^drm-pdev:\s*(\S+)/m.exec(fdinfo)?.[1];
  const client = /^drm-client-id:\s*(\S+)/m.exec(fdinfo)?.[1];
  if (!slot || !client) return null;
  for (const kind of ["memory", "resident", "total"]) {
    const found = [...fdinfo.matchAll(new RegExp(`^drm-${kind}-(?:vram|local)\\d*:\\s*(\\d+)\\s*(\\w*)`, "gm"))];
    if (found.length) return { slot, client, memory: found.reduce((sum, [, value, unit]) => sum + Number(value) * (units[unit!] ?? 1), 0) };
  }
  return { slot, client, memory: 0 };
}

// The programs on AMD and Intel cards, by the card's PCI address. Other users' programs can't be read.
export async function linuxPrograms(): Promise<Map<string, GpuProcess[]>> {
  const bySlot = new Map<string, GpuProcess[]>();
  const pids = (await readdir("/proc").catch((): string[] => [])).filter((n) => /^\d+$/.test(n));
  await Promise.all(pids.map(async (pid) => {
    const seen = new Set<string>();
    const held = new Map<string, number>();
    for (const fd of await readdir(`/proc/${pid}/fd`).catch((): string[] => [])) {
      if (!(await readlink(`/proc/${pid}/fd/${fd}`).catch(() => "")).startsWith("/dev/dri/")) continue;
      const use = drmClient(await readFile(`/proc/${pid}/fdinfo/${fd}`, "utf8").catch(() => ""));
      // Copies of one open file count once.
      if (!use || seen.has(`${use.slot} ${use.client}`)) continue;
      seen.add(`${use.slot} ${use.client}`);
      held.set(use.slot, (held.get(use.slot) ?? 0) + use.memory);
    }
    if (!held.size) return;
    const command = (await readFile(`/proc/${pid}/cmdline`, "utf8").catch(() => "")).split("\0")[0] ?? "";
    for (const [slot, memory] of held)
      if (memory) bySlot.set(slot, [...(bySlot.get(slot) ?? []), { pid: Number(pid), name: programName(command) || pid, memory }]);
  }));
  return bySlot;
}

// Prints Windows' own list of cards with their real memory (Win32_VideoController stops at 4 GB), and its counters of
// graphics memory per card and program, whose class names are the same in every language.
export const windowsScript = `
Get-ChildItem 'HKLM:\\SOFTWARE\\Microsoft\\DirectX' -ErrorAction SilentlyContinue | ForEach-Object { $c = Get-ItemProperty $_.PSPath
  if ($c.AdapterLuid) { "card|$($c.AdapterLuid)|$($c.VendorId)|$($c.DedicatedVideoMemory)|$($c.Description)" } }
Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUAdapterMemory -ErrorAction SilentlyContinue | ForEach-Object { "used|$($_.Name)|$($_.DedicatedUsage)" }
$names = @{}; Get-Process | ForEach-Object { $names[[string]$_.Id] = $_.ProcessName }
Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUProcessMemory -ErrorAction SilentlyContinue | Where-Object { $_.DedicatedUsage -gt 0 } | ForEach-Object {
  "program|$($_.Name)|$($_.DedicatedUsage)|$($names[($_.Name -split '_')[1]])" }`;

const pciVendors: Record<number, GpuVendor> = { 0x10de: "nvidia", 0x1002: "amd", 0x8086: "intel" };
// The software renderer Windows lists as a card.
const microsoft = 0x1414;

// The cards in what `windowsScript` prints. Counters name a card "luid_0x<high>_0x<low>", the registry gives one number.
export function windowsGpus(printed: string): Gpu[] {
  const rows = printed.split("\n").map((l) => l.trim().split("|"));
  const luidOf = (name: string) => /luid_(0x[0-9a-f]+_0x[0-9a-f]+)/i.exec(name)?.[1]?.toLowerCase();
  const sum = new Map<string, number>();
  for (const [kind, name, bytes] of rows) {
    const luid = kind === "used" && luidOf(name ?? "");
    if (luid) sum.set(luid, (sum.get(luid) ?? 0) + (Number(bytes) || 0));
  }
  const hex = (n: bigint) => `0x${n.toString(16).padStart(8, "0")}`;
  return rows.filter(([kind, luid]) => kind === "card" && /^\d+$/.test(luid ?? "")).flatMap(([, number, vendor, memory, name]): Gpu[] => {
    const luid = `${hex(BigInt(number!) >> 32n)}_${hex(BigInt(number!) & 0xffffffffn)}`;
    const used = sum.get(luid);
    // The registry keeps cards that are gone; only those there now are counted.
    if (used === undefined || Number(vendor) === microsoft) return [];
    const byPid = new Map<number, GpuProcess>();
    for (const [kind, counter, bytes, program] of rows) {
      if (kind !== "program" || luidOf(counter ?? "") !== luid) continue;
      const pid = Number(/^pid_(\d+)/.exec(counter!)?.[1]);
      byPid.set(pid, { pid, name: program || String(pid), memory: (byPid.get(pid)?.memory ?? 0) + (Number(bytes) || 0) });
    }
    const total = Number(memory) || 0;
    return [{ vendor: pciVendors[Number(vendor)] ?? "other", name: name ?? "", memory: total, free: Math.max(0, total - used), programs: [...byPid.values()] }];
  });
}

// One of the AI Node's running servers: the model it holds, its process when known, and what that should take on each
// card (by the card's id), used where the system doesn't tell.
export interface ModelServer { label: string; pid: number | null; estimate: Record<string, number>; note?: Record<string, string> }

// A part of a card's memory. `estimated`: reckoned from the model's size, not measured.
export interface CardUse { id: string; kind: "model" | "app" | "other"; label: string; note?: string; memory: number; estimated?: boolean }

const least = 32 * kib ** 2;

export function cardUses(gpu: Gpu, servers: ModelServer[], isApp: (program: string) => boolean): CardUse[] {
  const used = gpu.free === null ? null : Math.max(0, gpu.memory - gpu.free);
  const programs = gpu.programs ?? [];
  const uses: CardUse[] = [];
  const add = (use: Omit<CardUse, "id">) => {
    const same = uses.find((u) => u.kind === use.kind && u.label === use.label);
    if (same) same.memory += use.memory;
    else uses.push({ ...use, id: `${use.kind}:${use.label}` });
  };
  // Not yet told apart: what the card has taken, less what is listed.
  let rest = used === null ? Infinity : Math.max(0, used - programs.reduce((sum, p) => sum + p.memory, 0));
  for (const server of servers) {
    const note = server.note?.[gpu.id ?? ""];
    const measured = programs.find((p) => p.pid === server.pid);
    const estimate = Math.min(rest, server.estimate[gpu.id ?? ""] ?? 0);
    if (measured) add({ kind: "model", label: server.label, note, memory: measured.memory });
    else if (estimate) {
      add({ kind: "model", label: server.label, note, memory: estimate, estimated: true });
      rest -= estimate;
    }
  }
  const mine = new Set(servers.map((s) => s.pid));
  for (const p of programs) if (!mine.has(p.pid)) add(isApp(p.name) ? { kind: "app", label: "MakeWork", memory: p.memory } : { kind: "other", label: p.name, memory: p.memory });
  if (Number.isFinite(rest) && rest) add({ kind: "other", label: programs.length ? "The system and the driver" : "Other programs", memory: rest });
  const order = { model: 0, app: 1, other: 2 };
  return uses.filter((u) => u.memory >= least).toSorted((a, b) => order[a.kind] - order[b.kind] || b.memory - a.memory);
}
