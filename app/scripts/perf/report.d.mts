// Types for scripts/perf/report.mjs, which runs as plain JavaScript.
export interface PerfReport {
  name: string;
  tag?: string | null;
  commitDate?: string;
  // The commit's version tag, else the newest release and the commit ("1.1.3+07b6053").
  version: string;
  date: string;
  commit: string;
  drawn: boolean;
  metrics: Partial<Record<string, number | null>>;
  machine?: Record<string, unknown>;
  warnings?: string[];
}
export type HistoryRow = { label: string; tag: string | null; version: string; date: string; commit: string; drawn: boolean } & Record<string, unknown>;
export interface LatestRow {
  metric: string;
  label: string;
  value: number | null;
  previous: number | null;
  previousLabel: string | null;
  change: number | null;
}
export const devName: string;
export const metrics: [string, string][];
export function reportName(commit: string, changed: boolean): string;
export function versionTag(tags: string[]): string | null;
export function labelOf(report: PerfReport): string;
export function sortReports(reports: PerfReport[]): PerfReport[];
export function historyRows(reports: PerfReport[]): HistoryRow[];
export function latestRows(reports: PerfReport[]): LatestRow[];
export function readReports(dir: string): PerfReport[];
export function saveReport(dir: string, report: PerfReport): void;
