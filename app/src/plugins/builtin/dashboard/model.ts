import { parseCsv } from "../../csv";

export const sourcesTable = "makework_dashboard_sources";
export const widgetsTable = "makework_dashboard_widgets";
export const readingsTable = "makework_dashboard_readings";
export const sourceKinds = ["Channel", "JSON", "CSV", "Live JSON"] as const;
export const views = ["Bar", "Line", "Stacked area", "Pie", "Spider", "Scatter", "Number", "Table", "JSON"] as const;
// The views that show several series together.
export const multiViews: readonly Widget["view"][] = ["Bar", "Line", "Stacked area", "Spider", "Scatter"];
export const measures = ["Count", "Sum", "Average", "Median", "Percentile", "Minimum", "Maximum", "Values"] as const;
export type RecordRow = Record<string, unknown>;
export interface Source {
  name: string;
  kind: typeof sourceKinds[number];
  text: string;
  path: string;
  channelId: number;
  key: string;
  seconds: number;
  auth: "None" | "Bearer" | "X-API-Key";
  // A workspace credential's name; empty asks for the token when connecting.
  credential: string;
}
export interface Widget {
  title: string;
  source: string;
  view: typeof views[number];
  group: string;
  showEmpty: boolean;
  measure: typeof measures[number];
  value: string;
  series: string[];
  split: string;
  percentile: number;
  unit: string;
  decimals: number;
  normalize: boolean;
  // A spider graph's axes are the value fields, each on its own scale, and its shapes the groups; else the other way round.
  fieldAxes: boolean;
  filter: string;
  match: string;
  sort: "Source order" | "Highest first" | "Lowest first" | "Label";
  width: number;
  height: number;
  start: number;
  color: string;
}
export const colors = ["accent", "success", "warning", "link", "danger", "text-muted"];
export const newSource = (): Source => ({ name: "", kind: "Channel", text: "", path: "", channelId: 0, key: "", seconds: 300, auth: "None", credential: "" });
export const newWidget = (): Widget => ({
  title: "", source: "", view: "Bar", group: "", showEmpty: true, measure: "Count", value: "", filter: "", match: "",
  series: [], split: "", percentile: 95, unit: "", decimals: -1, normalize: false, fieldAxes: false,
  sort: "Source order", width: 6, height: 4, start: 0, color: "accent",
});

function config<T extends object>(text: unknown, defaults: T): T {
  const raw = JSON.parse(String(text));
  if (!raw || typeof raw !== "object") throw new Error("Invalid dashboard settings.");
  for (const k of Object.keys(defaults) as (keyof T)[]) {
    if (typeof raw[k] === typeof defaults[k]) defaults[k] = raw[k];
  }
  return defaults;
}

export function sourceConfig(text: unknown): Source {
  const s = config(text, newSource());
  if (!sourceKinds.includes(s.kind) || !["None", "Bearer", "X-API-Key"].includes(s.auth)) throw new Error("Unsupported source.");
  s.seconds = Math.max(30, Math.min(86400, s.seconds));
  return s;
}

export function widgetConfig(text: unknown): Widget {
  const w = config(text, newWidget());
  if (!views.includes(w.view) || !measures.includes(w.measure)) throw new Error("Unsupported widget.");
  w.series = Array.isArray(w.series) ? [...new Set(w.series.filter((v) => typeof v === "string" && v && v !== w.value))].slice(0, 5) : [];
  w.percentile = Math.min(100, Math.max(0, w.percentile));
  w.decimals = Math.max(-1, Math.min(6, Math.round(w.decimals)));
  w.unit = w.unit.slice(0, 16);
  w.width = Math.max(2, Math.min(12, Math.round(w.width)));
  w.start = Math.max(0, Math.min(13 - w.width, Math.round(w.start)));
  w.height = Math.max(2, Math.min(12, Math.round(w.height)));
  if (!colors.includes(w.color)) w.color = "accent";
  return w;
}

export function feedUrl(text: string) {
  const url = new URL(text);
  if (url.protocol !== "https:" || url.username || url.password) throw new Error("Use an HTTPS URL without credentials.");
  return url.href;
}

export function snapshot(source: Source): unknown {
  if (source.kind === "CSV") {
    const [header, ...rows] = parseCsv(source.text);
    const names = header?.map((name) => name.trim());
    if (!names?.length || names.some((n) => !n) || new Set(names).size !== names.length)
      throw new Error("Give every CSV column a unique heading.");
    return rows.filter((r) => r.some(Boolean)).map((row) => Object.fromEntries(names.map((key, i) => [key, row[i] ?? ""])));
  }
  return JSON.parse(source.text);
}

export function selectPath(data: unknown, path: string) {
  if (!path.trim()) return data;
  for (const part of path.trim().split(".")) {
    if (!data || typeof data !== "object" || !Object.hasOwn(data, part)) throw new Error("No data at " + path);
    data = (data as RecordRow)[part];
  }
  return data;
}

export function records(data: unknown): RecordRow[] {
  return (Array.isArray(data) ? data : [data]).map((item) =>
    item && typeof item === "object" && !Array.isArray(item) ? item as RecordRow : { value: item });
}

export const cell = (row: RecordRow, key: string) => Object.hasOwn(row, key) ? row[key] : null;
export const display = (v: unknown) => v == null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
export function fieldLabel(key: string) {
  const spaced = key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replaceAll("_", " ");
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}
export const fields = (rows: RecordRow[]) => [...new Set(rows.flatMap((r) => Object.keys(r)))];
export const numeric = (v: unknown) => typeof v === "number" || (typeof v === "string" && v.trim()) ? Number(v) : NaN;
// How wide a table's columns are, in characters: what nearly all their values take, so one long value wraps instead of
// stretching its column, and a long name goes over a few lines.
const widestColumn = 36;
export function columnLayout(rows: RecordRow[], columns: string[]): { width: number; number: boolean }[] {
  return columns.map((name) => {
    const values = rows.map((row) => cell(row, name)).filter((v) => display(v));
    const lengths = values.map((v) => display(v).length).sort((a, b) => a - b);
    const label = fieldLabel(name);
    const word = Math.max(...label.split(" ").map((w) => w.length));
    const width = Math.max(lengths[Math.ceil(lengths.length * 0.95) - 1] ?? 0, Math.min(word, 14), Math.ceil(label.length / 3)) + 1;
    return { width: Math.min(widestColumn, Math.max(4, width)), number: values.length > 0 && values.every((v) => !Number.isNaN(numeric(v))) };
  });
}
export const filtered = (rows: RecordRow[], w: Widget) => w.filter ? rows.filter((r) => display(cell(r, w.filter)) === w.match) : rows;

export interface Point { label: string; value: number; row?: number }
export function summarize(rows: RecordRow[], w: Widget, labels: string[] = []): Point[] {
  const groups = new Map<string, { count: number; total: number; min: number; max: number; samples: number[] }>();
  if (w.showEmpty && w.measure === "Count" && w.group && w.view !== "Number") {
    for (const label of labels) groups.set(label, { count: 0, total: 0, min: 0, max: 0, samples: [] });
  }
  const quantile = w.measure === "Median" || w.measure === "Percentile";
  let points: Point[] = [];
  for (const [index, row] of rows.entries()) {
    const label = w.view === "Number" ? "All" : w.group ? display(cell(row, w.group)) || "(empty)" : String(index + 1);
    const value = w.measure === "Count" ? 1 : numeric(cell(row, w.value));
    if (!Number.isFinite(value)) continue;
    if (w.measure === "Values" || w.view === "Scatter") {
      if (w.view !== "Scatter" || Number.isFinite(numeric(label))) points.push({ label, value });
      continue;
    }
    const group = groups.get(label) ?? { count: 0, total: 0, min: value, max: value, samples: [] as number[] };
    if (quantile) group.samples.push(value);
    group.count++;
    group.total += value;
    group.min = Math.min(group.min, value);
    group.max = Math.max(group.max, value);
    groups.set(label, group);
  }
  if (groups.size) points = [...groups].map(([label, g]) => ({ label, value:
    quantile ? percentile(g.samples, w.measure === "Median" ? 50 : w.percentile) :
    w.measure === "Average" ? g.total / g.count : w.measure === "Maximum" ? g.max : w.measure === "Minimum" ? g.min : g.total,
  }));
  if (w.view === "Number" && w.measure === "Count" && !rows.length) return [{ label: "All", value: 0 }];
  if (w.sort === "Label") points.sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
  if (w.sort === "Highest first") points.sort((a, b) => b.value - a.value);
  if (w.sort === "Lowest first") points.sort((a, b) => a.value - b.value);
  return points;
}

export function movePosition(items: { position: number }[], from: number, to: number) {
  const rest = items.filter((_, i) => i !== from);
  if (!rest.length) return 0;
  if (to <= 0) return rest[0].position - 1;
  if (to >= rest.length) return rest[rest.length - 1].position + 1;
  return (rest[to - 1].position + rest[to].position) / 2;
}

function percentile(values: number[], p: number) {
  values.sort((a, b) => a - b);
  const index = p / 100 * (values.length - 1);
  const low = Math.floor(index);
  return values[low] + (values[Math.ceil(index)] - values[low]) * (index - low);
}

export function formatValue(n: number, w: Widget) {
  const precision = w.decimals;
  const unit = w.unit.trim();
  const value = unit === "Fraction to %" ? n * 100 : n;
  const text = value.toLocaleString(undefined, precision < 0 ? { maximumFractionDigits: 4 }
    : { minimumFractionDigits: precision, maximumFractionDigits: precision });
  return text + (!unit ? "" : unit === "%" || unit === "Fraction to %" ? "%" : " " + unit);
}

export type Rule = { field: string; value: string };
export interface Filters { date: string; from: string; to: string; rules: Rule[] }
export const noFilters = (): Filters => ({ date: "", from: "", to: "", rules: [] });

export function applyFilters(rows: RecordRow[], filters: Filters) {
  const date = filters.date && (filters.from || filters.to) && rows.some((row) => Object.hasOwn(row, filters.date));
  const rules = filters.rules.filter((r) => rows.some((row) => Object.hasOwn(row, r.field)));
  if (!date && !rules.length) return rows;
  return rows.filter((row) => {
    if (date) {
      const day = display(cell(row, filters.date)).slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || (filters.from && day < filters.from) || (filters.to && day > filters.to)) return false;
    }
    return rules.every((r) => display(cell(row, r.field)) === r.value);
  });
}

export interface Series { name: string; points: Point[] }
export function seriesOf(rows: RecordRow[], w: Widget, labels: string[] = []): Series[] {
  const multi = multiViews.includes(w.view);
  if (multi && w.split && !byFields(w)) {
    const groups = new Map<string, RecordRow[]>();
    for (const row of rows) {
      const name = display(cell(row, w.split)) || "(empty)";
      const group = groups.get(name) ?? [];
      group.push(row);
      groups.set(name, group);
      if (groups.size > colors.length) return [];
    }
    return [...groups].map(([name, data]) => ({ name, points: summarize(data, w, labels) }));
  }
  const fields = multi && w.measure !== "Count" ? [w.value, ...w.series] : [w.value];
  return fields.map((value) => ({
    name: w.measure === "Count" ? "Count" : value,
    points: w.measure === "Values" && fields.length > 1
      ? rows.flatMap((record, row) => {
          const y = numeric(cell(record, value));
          const label = w.group ? display(cell(record, w.group)) || "(empty)" : String(row + 1);
          if (!Number.isFinite(y) || (w.view === "Scatter" && !Number.isFinite(numeric(label)))) return [];
          return [{ label, value: y, row }];
        })
      : summarize(rows, { ...w, value }, labels),
  }));
}

export const byFields = (w: Widget) => w.view === "Spider" && w.fieldAxes && w.measure !== "Count";

export interface SpiderAxis { label: string; values: (number | null)[]; most: number }
export const mostAxes = 24;
// The axes of a spider graph and the shapes on it, at most one for each color; `left` counts the shapes without one.
export function spiderOf(series: Series[], categories: ReturnType<typeof alignSeries>, w: Widget): { axes: SpiderAxis[]; shapes: string[]; left: number } {
  const most = (values: (number | null)[]) => Math.max(0, ...values.map((v) => v ?? 0));
  if (byFields(w)) {
    const shown = categories.slice(0, colors.length);
    const axes = series.map((s, i) => {
      const values = shown.map((c) => c.values[i]);
      return { label: fieldLabel(s.name), values, most: most(values) };
    });
    return { axes, shapes: shown.map((c) => c.label), left: categories.length - shown.length };
  }
  const shared = most(categories.flatMap((c) => c.values));
  return { axes: categories.map((c) => ({ ...c, most: shared })), shapes: series.map((s) => s.name), left: 0 };
}

export function alignSeries(series: Series[], w: Widget) {
  const categories = new Map<string, { label: string; values: (number | null)[] }>();
  if (series.some((s) => s.points.some((p) => p.row !== undefined))) {
    const labels = new Map<number, string>();
    for (const line of series) for (const point of line.points) if (point.row !== undefined) labels.set(point.row, point.label);
    for (const [row, label] of [...labels].sort((a, b) => a[0] - b[0]))
      categories.set(String(row), { label, values: Array<number | null>(series.length).fill(null) });
  }
  series.forEach((line, i) => {
    const seen = new Map<string, number>();
    for (const point of line.points) {
      const occurrence = seen.get(point.label) ?? 0;
      seen.set(point.label, occurrence + 1);
      const key = point.row === undefined ? JSON.stringify([point.label, occurrence]) : String(point.row);
      const category = categories.get(key) ?? { label: point.label, values: Array<number | null>(series.length).fill(null) };
      category.values[i] = point.value;
      categories.set(key, category);
    }
  });
  const ordered = [...categories.values()];
  if (w.sort === "Label") ordered.sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
  if (w.sort === "Highest first" || w.sort === "Lowest first") {
    const direction = w.sort === "Highest first" ? -1 : 1;
    ordered.sort((a, b) => direction * ((a.values[0] ?? 0) - (b.values[0] ?? 0)));
  }
  if (w.view === "Stacked area" && w.normalize) {
    for (const row of ordered) {
      const sum = row.values.reduce<number>((n, v) => n + (v ?? 0), 0);
      row.values = row.values.map((v) => sum ? (v ?? 0) / sum * 100 : 0);
    }
  }
  return ordered;
}
