// The processor core that programs in terminals leave to the app (electron/spareCore.js).
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { coresToUse, onCores, yieldToApp } from "../../electron/spareCore.js";

// A computer whose cores have these threads, and a top speed each.
function computer(cores: { threads: number[]; speed?: number }[], allowed?: string) {
  const files: Record<string, string> = {
    "/proc/self/status": `Name:\tmakework\nCpus_allowed:\tffff\nCpus_allowed_list:\t${allowed ?? cores.flatMap((c) => c.threads).sort((a, b) => a - b).join(",")}\n`,
  };
  for (const { threads, speed } of cores) for (const cpu of threads) {
    files[`/sys/devices/system/cpu/cpu${cpu}/topology/thread_siblings_list`] = threads.join(",");
    if (speed) files[`/sys/devices/system/cpu/cpu${cpu}/cpufreq/cpuinfo_max_freq`] = String(speed);
  }
  return { platform: "linux", read: (file: string) => files[file] ?? "" };
}

describe("coresToUse", () => {
  it("leaves out one core with both its threads", () => {
    expect(coresToUse(computer([0, 1, 2, 3].map((n) => ({ threads: [n, n + 4] }))))).toBe("0,1,2,4,5,6");
  });

  it("leaves out a fast core where they differ", () => {
    const cores = [{ threads: [0, 1], speed: 5000 }, { threads: [2, 3], speed: 5000 }, { threads: [4], speed: 3000 }, { threads: [5], speed: 3000 }];
    expect(coresToUse(computer(cores))).toBe("0,1,4,5");
  });

  it("stays within the processors the app may use", () => {
    const cores = Array.from({ length: 8 }, (_, n) => ({ threads: [n] }));
    expect(coresToUse(computer(cores, "0-3,6"))).toBe("0,1,2,3");
  });

  it("leaves nothing out with few cores, or where the system doesn't say", () => {
    expect(coresToUse(computer([0, 1, 2].map((n) => ({ threads: [n, n + 3] }))))).toBeNull();
    expect(coresToUse({ platform: "linux", read: () => "" })).toBeNull();
    expect(coresToUse({ ...computer([0, 1, 2, 3].map((n) => ({ threads: [n] }))), platform: "win32" })).toBeNull();
  });
});

describe("onCores", () => {
  it("starts the program itself when no core is left out", () => {
    expect(onCores(null, "bash", ["-c", "make"])).toEqual({ program: "bash", args: ["-c", "make"] });
  });

  it.runIf(process.platform === "linux")("hands taskset the program, or starts it without where taskset is missing or refuses", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "mw-cores-"));
    const run = (taskset: string | null) => {
      if (taskset) {
        writeFileSync(path.join(dir, "taskset"), `#!/bin/sh\n${taskset}\n`);
        chmodSync(path.join(dir, "taskset"), 0o755);
      }
      const { args } = onCores("0-2", "/bin/echo", ["two words", "$HOME"]);
      return spawnSync("/bin/sh", args, { encoding: "utf8", env: { PATH: dir } });
    };
    try {
      expect(run(null)).toMatchObject({ stdout: "two words $HOME\n", stderr: "", status: 0 });
      expect(run('[ "$3" = true ] || { shift 2; echo "on 0-2:" "$@"; }').stdout).toBe("on 0-2: /bin/echo two words $HOME\n");
      expect(run("echo refused >&2; exit 1")).toMatchObject({ stdout: "two words $HOME\n", stderr: "", status: 0 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("yieldToApp", () => {
  it("lowers the priority on Windows only, and never fails", () => {
    const setPriority = vi.fn(() => { throw new Error("gone"); });
    yieldToApp(12, { platform: "linux", setPriority });
    expect(setPriority).not.toHaveBeenCalled();
    yieldToApp(12, { platform: "win32", setPriority });
    expect(setPriority).toHaveBeenCalledWith(12, os.constants.priority.PRIORITY_BELOW_NORMAL);
  });
});
