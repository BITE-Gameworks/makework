// What an editor costs while someone codes and while it waits: its processes, their memory and CPU, read from /proc
// (Linux; elsewhere nothing is measured). Memory is PSS, which splits pages shared by several processes between them,
// so the processes of one app add up to what it uses.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

export const canMeasure = process.platform === "linux";

const ticksPerSecond = (() => {
  try {
    return Number(execFileSync("getconf", ["CLK_TCK"], { encoding: "utf8" }).trim()) || 100;
  } catch {
    return 100;
  }
})();

function allProcesses() {
  const found = new Map();
  for (const name of readdirSync("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const stat = readFileSync(`/proc/${name}/stat`, "utf8");
      // The fields after the command's name, which can hold spaces: state, ppid, ... utime and stime are 11 and 12.
      const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      found.set(Number(name), { pid: Number(name), ppid: Number(fields[1]), ticks: Number(fields[11]) + Number(fields[12]) });
    } catch {
      // It ended while being read.
    }
  }
  return found;
}

function treeOf(root, all) {
  const children = new Map();
  for (const each of all.values()) children.set(each.ppid, [...(children.get(each.ppid) ?? []), each.pid]);
  const tree = [];
  const walk = (pid) => {
    if (all.has(pid)) tree.push(all.get(pid));
    for (const child of children.get(pid) ?? []) walk(child);
  };
  walk(root);
  return tree;
}

const argsOf = (pid) => {
  try {
    const args = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").filter(Boolean);
    // Chromium rewrites its processes' titles into one line; its options all start with "--".
    if (args.length !== 1 || !args[0].includes(" --")) return args;
    const [program, ...options] = args[0].split(" --");
    return [program, ...options.map((option) => `--${option}`)];
  } catch {
    return [];
  }
};

const pssOf = (pid) => {
  try {
    return Number(/^Pss:\s+(\d+) kB/m.exec(readFileSync(`/proc/${pid}/smaps_rollup`, "utf8"))?.[1] ?? 0) * 1024;
  } catch {
    return 0;
  }
};

// What a process is, as a report reads it: Electron's own kinds ("renderer", "utility node"), a script run by
// Node or Electron ("node tsserver.js"), or a program's name ("clangd").
function kindOf(pid) {
  const args = argsOf(pid);
  const option = (name) => args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
  const type = option("type");
  if (type === "utility") return `utility ${(option("utility-sub-type") ?? "").split(".")[0]}`.trim();
  if (type) return type;
  const script = args.slice(1).find((arg) => /\.[cm]?js$/.test(arg));
  return script ? `node ${path.basename(script)}` : path.basename(args[0] ?? "?");
}

// The Electron app a launcher started (MakeWork's dev script runs Vite itself and starts Electron as its child).
export function electronUnder(pid) {
  return treeOf(pid, allProcesses()).find((each) => each.pid !== pid && /electron$/.test(path.basename(argsOf(each.pid)[0] ?? "")) && !argsOf(each.pid).some((arg) => arg.startsWith("--type=")))?.pid ?? null;
}

// Samples `root` and everything under it every second until stopped.
export function startSampling(root, everyMs = 1000) {
  const samples = [];
  const kinds = new Map();
  const take = () => {
    const processes = treeOf(root, allProcesses()).map((each) => {
      if (!kinds.has(each.pid)) kinds.set(each.pid, each.pid === root ? "main" : kindOf(each.pid));
      return { pid: each.pid, ticks: each.ticks, pss: pssOf(each.pid), kind: kinds.get(each.pid) };
    });
    samples.push({ at: Date.now(), processes });
  };
  take();
  const timer = setInterval(take, everyMs);
  return {
    samples,
    stop() {
      clearInterval(timer);
      take();
      return samples;
    },
  };
}

const megabytes = (bytes) => Math.round(bytes / 1024 / 1024);
const percent = (ticks, seconds) => Math.round((ticks / ticksPerSecond / seconds) * 1000) / 10;

// The processes, memory and CPU between two times. CPU is a percent of one core: 150 is one and a half cores busy.
export function summarize(samples, from, to) {
  const inside = samples.filter((sample) => sample.at >= from && sample.at <= to);
  if (inside.length < 2) return null;
  const seconds = (inside.at(-1).at - inside[0].at) / 1000;
  // A process's CPU in the window: from its first sample there, or from its start when it started inside it.
  const spent = new Map();
  inside.forEach((sample, index) => {
    for (const each of sample.processes) {
      const known = spent.get(each.pid);
      if (known) known.last = each.ticks;
      else spent.set(each.pid, { first: index === 0 ? each.ticks : 0, last: each.ticks, kind: each.kind });
    }
  });
  const kinds = new Map();
  const kind = (name) => kinds.get(name) ?? kinds.set(name, { kind: name, count: 0, pss: 0, ticks: 0 }).get(name);
  for (const each of inside.at(-1).processes) {
    kind(each.kind).count++;
    kind(each.kind).pss += each.pss;
  }
  for (const each of spent.values()) kind(each.kind).ticks += each.last - each.first;
  const averagePss = inside.reduce((sum, sample) => sum + sample.processes.reduce((total, each) => total + each.pss, 0), 0) / inside.length;
  return {
    seconds: Math.round(seconds),
    processes: inside.at(-1).processes.length,
    memoryMB: megabytes(averagePss),
    cpu: percent([...spent.values()].reduce((sum, each) => sum + each.last - each.first, 0), seconds),
    kinds: [...kinds.values()].sort((a, b) => b.pss - a.pss)
      .map((each) => ({ kind: each.kind, count: each.count, memoryMB: megabytes(each.pss), cpu: percent(each.ticks, seconds) })),
  };
}

// Waits until `root` and everything under it have used less than `cpu` percent for `seconds` (at most `limitMs`), so
// work left from starting or from earlier questions isn't counted. Whether it went quiet.
export async function settle(root, { cpu = 5, seconds = 5, limitMs = 120_000 } = {}) {
  const sampler = startSampling(root);
  const started = Date.now();
  try {
    while (Date.now() - started < limitMs) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      const now = Date.now();
      const recent = summarize(sampler.samples, now - seconds * 1000 - 500, now);
      if (recent && recent.seconds >= seconds - 1 && recent.cpu < cpu) return true;
    }
    return false;
  } finally {
    sampler.stop();
  }
}
