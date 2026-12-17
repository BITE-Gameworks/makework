// Performance reports (scripts/perf/measure.mjs): one file per measured commit in app/perf/<commit>.json, labelled
// with the commit's version tag when it has one, and app/perf/dev.json for a run with uncommitted changes.
// history.json lists them all as flat rows, oldest commit first and dev last, for a dashboard channel's "Live JSON"
// source (docs/testing.md, "Performance reports").
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

export const devName = "dev";

// The numbers a report holds, in the order the dashboard rows list them. Lower is better for all of them.
export const metrics = [
  ["startupMs", "Start until the page is ready"],
  ["channelSwitchMs", "Opening a channel, average"],
  ["ramStartMB", "RAM at the start screen"],
  ["ramWorkspaceMB", "RAM with the workspace's channels kept"],
  ["ramHiddenMB", "RAM hidden in the tray"],
  ["mainMB", "RAM of the main process"],
  ["rendererMB", "RAM of the app page's processes"],
  ["gpuProcessMB", "RAM of the graphics process"],
  ["vramMB", "VRAM while shown"],
  ["cpuVisiblePct", "CPU while shown and idle"],
  ["cpuHiddenPct", "CPU hidden in the tray"],
  ["heapMB", "JavaScript heap after the channel rounds"],
  ["heapGrowthKBPerRound", "JavaScript heap growth per channel round"],
  ["detachedViews", "Channel views left in memory after the rounds"],
];

// Which file a run writes: the commit's, or the development report when the working tree has uncommitted changes.
export function reportName(commit, changed) {
  return changed ? devName : commit;
}

// The version a commit's tags name ("v1.2.0" or "1.2.0"), else null.
export function versionTag(tags) {
  const tag = tags.map((t) => t.trim()).find((t) => /^v?\d+\.\d+\.\d+$/.test(t));
  return tag ? tag.replace(/^v/, "") : null;
}

// What a row is called: its version when tagged, else its commit.
export const labelOf = (report) => report.tag ?? (report.name === devName ? devName : report.commit);

// Oldest commit first, the development report last.
export function sortReports(reports) {
  const time = (r) => Date.parse(r.commitDate ?? r.date) || 0;
  return [...reports].sort((a, b) => (a.name === devName ? 1 : b.name === devName ? -1 : time(a) - time(b)));
}

// One flat row per report: what a dashboard groups and charts by. `change` columns compare with the report before.
export function historyRows(reports) {
  const rows = [];
  let before = null;
  for (const r of sortReports(reports)) {
    const row = {
      label: labelOf(r), tag: r.tag ?? null, commit: r.commit, version: r.version, date: r.date, drawn: r.drawn,
    };
    for (const [key] of metrics) {
      const value = r.metrics?.[key];
      row[key] = typeof value === "number" ? value : null;
      const prior = before?.metrics?.[key];
      row[`${key}Change`] = typeof value === "number" && typeof prior === "number" && prior !== 0
        ? Math.round(((value - prior) / prior) * 1000) / 10 : null;
    }
    rows.push(row);
    before = r;
  }
  return rows;
}

// The newest report as rows of metric, value and change, for a table or number widgets.
export function latestRows(reports) {
  const sorted = sortReports(reports);
  const last = sorted.at(-1);
  if (!last) return [];
  const prior = sorted.at(-2);
  return metrics.map(([key, label]) => {
    const value = last.metrics?.[key] ?? null;
    const was = prior?.metrics?.[key] ?? null;
    return {
      metric: key, label, value, previous: was, previousLabel: prior ? labelOf(prior) : null,
      change: typeof value === "number" && typeof was === "number" && was !== 0 ? Math.round(((value - was) / was) * 1000) / 10 : null,
    };
  });
}

export function readReports(dir) {
  const names = readdirSync(dir).filter((f) => /^([0-9a-f]{7,40}|dev)\.json$/.test(f));
  return names.map((f) => JSON.parse(readFileSync(path.join(dir, f), "utf8")));
}

// Writes the run's report (a commit measured again replaces its report), then history.json and latest.json from every report in the folder.
export function saveReport(dir, report) {
  writeFileSync(path.join(dir, `${report.name}.json`), JSON.stringify(report, null, 2) + "\n");
  const reports = readReports(dir);
  writeFileSync(path.join(dir, "history.json"), JSON.stringify(historyRows(reports), null, 2) + "\n");
  writeFileSync(path.join(dir, "latest.json"), JSON.stringify(latestRows(reports), null, 2) + "\n");
}
