// @vitest-environment node
import { existsSync, mkdtempSync, rmSync, statSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { nodeRuns, statusRewriteMs } from "../../electron/nodeStatus.js";
import { StatusFile, readStatus } from "../../src/node/status";

describe("a node's status file", () => {
  let dir: string;
  beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), "mw-status-"))));
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("is written when something changed, or after a long while", async () => {
    const file = new StatusFile(dir);
    const path = join(dir, "status.json");
    const writes = async (status: { at: number; online: number }) => {
      if (existsSync(path)) utimesSync(path, 1, 1);
      await file.write(status);
      return statSync(path).mtimeMs !== 1000;
    };
    expect(await writes({ at: 1000, online: 1 })).toBe(true);
    expect(await writes({ at: 11_000, online: 1 })).toBe(false);
    expect(await writes({ at: 21_000, online: 2 })).toBe(true);
    expect(await writes({ at: 21_000 + statusRewriteMs, online: 2 })).toBe(true);
    expect(await readStatus(dir)).toEqual({ at: 21_000 + statusRewriteMs, online: 2 });
  });

  it("is not written for transfers that come and go", async () => {
    const file = new StatusFile(dir);
    const report = (at: number, active: number) => ({ at, online: 1, sync: { active }, uploads: { active } });
    await file.write(report(1000, 0));
    await file.write(report(11_000, 1));
    expect(await readStatus(dir)).toEqual(report(1000, 0));
  });

  it("goes when the node stops, and stays gone", async () => {
    const file = new StatusFile(dir);
    await file.write({ at: 1 });
    void file.write({ at: 1 + statusRewriteMs });
    await file.close();
    await file.write({ at: 2 + 2 * statusRewriteMs });
    expect(await readStatus(dir)).toBeNull();
  });
});

describe("nodeRuns", () => {
  const now = 10 * statusRewriteMs;
  const up = 5 * statusRewriteMs;

  it("is so for a live process whose last report is within the hour", () => {
    expect(nodeRuns({ pid: process.pid, at: now - statusRewriteMs }, now, up)).toBe(true);
    expect(nodeRuns({ pid: process.pid, at: now - 2 * statusRewriteMs }, now, up)).toBe(false);
  });

  it("is not so for a report from before the computer started, a process that ended, or none", () => {
    expect(nodeRuns({ pid: process.pid, at: now - 60_000 }, now, 30_000)).toBe(false);
    expect(nodeRuns({ pid: 2 ** 30, at: now }, now, up)).toBe(false);
    expect(nodeRuns({ at: now }, now, up)).toBe(false);
    expect(nodeRuns(null, now, up)).toBe(false);
  });
});
