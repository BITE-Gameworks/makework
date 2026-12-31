// Programs in terminals leave one processor core to the app (docs/desktop.md, decision 0149): a build that fills every
// core makes the window wait for one with each frame. No Electron imports, so tests can load this.
import { readFileSync } from "node:fs";
import os from "node:os";

// With fewer, a whole core is too much to take from a build.
const fewestCores = 4;

const readText = (file) => {
  try {
    return readFileSync(file, "utf8").trim();
  } catch {
    return "";
  }
};

// The kernel's lists of processors: "0-6,8" is 0 to 6 and 8.
const parseList = (text) => text.split(",").filter(Boolean).flatMap((part) => {
  const [from, to = from] = part.split("-").map(Number);
  return Array.from({ length: to - from + 1 }, (_, i) => from + i);
});

// The processors terminal programs may use, as `taskset -c` takes them: all but one core, with every thread of it. Null
// where nothing is left out. The core is one of the fastest, since the window's work is worth little on a slow one.
export function coresToUse({ platform = process.platform, read = readText } = {}) {
  if (platform !== "linux") return null;
  const allowed = parseList(/^Cpus_allowed_list:\s*(\S+)/m.exec(read("/proc/self/status"))?.[1] ?? "");
  const cores = new Map();
  for (const cpu of allowed) {
    const dir = `/sys/devices/system/cpu/cpu${cpu}`;
    const threads = read(`${dir}/topology/thread_siblings_list`) || String(cpu);
    const speed = Number(read(`${dir}/cpufreq/cpuinfo_max_freq`)) || 0;
    const core = cores.get(threads) ?? { cpus: [], speed: 0 };
    core.cpus.push(cpu);
    core.speed = Math.max(core.speed, speed);
    cores.set(threads, core);
  }
  if (cores.size < fewestCores) return null;
  const spare = [...cores.values()].reduce((best, core) => (core.speed >= best.speed ? core : best));
  return allowed.filter((cpu) => !spare.cpus.includes(cpu)).join(",");
}

// Tried first: taskset may be missing, or refuse processors that are gone. `exec` keeps the process the terminal's own.
const startScript = 'cores=$1; shift; taskset -c "$cores" true 2>/dev/null && exec taskset -c "$cores" "$@"; exec "$@"';

// The program to start instead, so that `program` and all it starts stay on those cores.
export const onCores = (cores, program, args) =>
  cores ? { program: "sh", args: ["-c", startScript, "sh", cores, program, ...args] } : { program, args };

// Windows has no such prefix. Its programs run below the app's priority, which the ones they start inherit.
export function yieldToApp(pid, { platform = process.platform, setPriority = os.setPriority } = {}) {
  if (platform !== "win32" || !pid) return;
  try {
    setPriority(pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
  } catch {
    // It ended already, or runs as another user.
  }
}
