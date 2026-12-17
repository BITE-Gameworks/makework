import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { historyRows, latestRows, reportName, saveReport, sortReports, versionTag, type HistoryRow } from "../../scripts/perf/report.mjs";

const report = (commit: string, day: number, ramStartMB: number, tag: string | null = null, name = commit) => ({
  name, tag, commit, commitDate: `2026-12-${String(day).padStart(2, "0")}T12:00:00Z`, version: tag ?? `1.1.0+${commit}`,
  date: "2026-12-17", drawn: true, metrics: { ramStartMB },
});

describe("performance reports", () => {
  let dir = "";
  afterEach(() => dir && rmSync(dir, { recursive: true, force: true }));

  it("names a report after its commit, or dev with uncommitted changes", () => {
    expect(reportName("abc1234", false)).toBe("abc1234");
    expect(reportName("abc1234", true)).toBe("dev");
  });

  it("finds the version among a commit's tags", () => {
    expect(versionTag(["v1.2.0"])).toBe("1.2.0");
    expect(versionTag(["release", "1.3.1"])).toBe("1.3.1");
    expect(versionTag(["", "nightly"])).toBeNull();
  });

  it("orders commits by date with dev last, labelled by version tag when there is one", () => {
    const reports = [report("ccccccc", 3, 1, null, "dev"), report("bbbbbbb", 2, 1), report("aaaaaaa", 1, 1, "1.1.0")];
    expect(sortReports(reports).map((r) => r.name)).toEqual(["aaaaaaa", "bbbbbbb", "dev"]);
    expect(historyRows(reports).map((r) => r.label)).toEqual(["1.1.0", "bbbbbbb", "dev"]);
  });

  it("compares each report with the one before it", () => {
    const rows = historyRows([report("ccccccc", 3, 330, null, "dev"), report("bbbbbbb", 2, 400), report("aaaaaaa", 1, 500, "1.0.0")]);
    expect(rows.map((r) => [r.label, r.ramStartMB, r.ramStartMBChange])).toEqual([["1.0.0", 500, null], ["bbbbbbb", 400, -20], ["dev", 330, -17.5]]);
    expect(rows[0].channelSwitchMs).toBeNull();
    const latest = latestRows([report("aaaaaaa", 1, 500, "1.0.0"), report("bbbbbbb", 2, 400)]).find((r) => r.metric === "ramStartMB");
    expect(latest).toMatchObject({ value: 400, previous: 500, previousLabel: "1.0.0", change: -20 });
  });

  it("keeps one file per commit and rewrites the history from all of them", () => {
    dir = mkdtempSync(path.join(os.tmpdir(), "perf-test-"));
    saveReport(dir, report("aaaaaaa", 1, 500, "1.0.0"));
    saveReport(dir, report("bbbbbbb", 2, 450, null, "dev"));
    saveReport(dir, report("bbbbbbb", 2, 420, null, "dev"));
    const history: HistoryRow[] = JSON.parse(readFileSync(path.join(dir, "history.json"), "utf8"));
    expect(history.map((r) => [r.label, r.ramStartMB])).toEqual([["1.0.0", 500], ["dev", 420]]);
  });
});
