import { createRoot, createSignal } from "solid-js";
import { expect, it, vi } from "vitest";
import type { ChannelContext } from "../../../../src/plugins/types";
import {
  alignSeries, applyFilters, formatValue, newSource, columnLayout, newWidget, seriesOf, spiderOf, summarize, widgetConfig,
} from "../../../../src/plugins/builtin/dashboard/model";
import { createReading } from "../../../../src/plugins/builtin/dashboard/source";

const samples = [
  { date: "2026-12-01", version: "1", gpu: "A", frame: 10, physics: 2 },
  { date: "2026-12-01", version: "2", gpu: "B", frame: 12, physics: 3 },
  { date: "2026-12-02", version: "2", gpu: "A", frame: 18, physics: 9 },
  { date: "2026-12-02", version: "1", gpu: "B", frame: 20, physics: 7 },
];
const frame = { ...newWidget(), group: "date", value: "frame" };

it("interpolates percentiles per group, ignoring missing samples", () => {
  const rows = [...samples, { date: "2026-12-02", frame: null }];
  expect(summarize(rows, { ...frame, measure: "Median" }).map((p) => p.value)).toEqual([11, 19]);
  expect(summarize(rows, { ...frame, measure: "Percentile", percentile: 95 })[0].value).toBeCloseTo(11.9);
  expect(summarize(rows, { ...frame, measure: "Percentile", percentile: 0 })[0].value).toBe(10);
  expect(summarize(rows, { ...frame, measure: "Percentile", percentile: 100 })[0].value).toBe(12);
});

it("aligns independent series by category, including missing groups", () => {
  const w = { ...frame, split: "version", measure: "Average" as const };
  expect(alignSeries(seriesOf(samples.slice(0, 3), w), w)).toEqual([
    { label: "2026-12-01", values: [10, 12] },
    { label: "2026-12-02", values: [null, 18] },
  ]);
});

it("normalizes stacked numeric columns and keeps zero totals finite", () => {
  const w = { ...frame, series: ["physics"], measure: "Sum" as const, view: "Stacked area" as const, normalize: true };
  const result = alignSeries(seriesOf([...samples, { date: "2026-12-03", frame: 0, physics: 0 }], w), w);
  expect(result[0].values[0]).toBeCloseTo(100 * 22 / 27);
  expect(result[2].values).toEqual([0, 0]);
});

it("draws spider graphs with an axis for each group, or for each field on its own scale", () => {
  const spider = { ...frame, view: "Spider" as const, group: "gpu", series: ["physics"], measure: "Average" as const };
  const of = (w: typeof spider) => { const series = seriesOf(samples, w); return spiderOf(series, alignSeries(series, w), w); };
  expect(of(spider)).toEqual({ shapes: ["frame", "physics"], left: 0, axes: [
    { label: "A", values: [14, 5.5], most: 16 }, { label: "B", values: [16, 5], most: 16 },
  ] });
  expect(of({ ...spider, fieldAxes: true })).toEqual({ shapes: ["A", "B"], left: 0, axes: [
    { label: "Frame", values: [14, 16], most: 16 }, { label: "Physics", values: [5.5, 5], most: 5.5 },
  ] });
});

it("sizes table columns by their values, not by long names or a single long value", () => {
  const rows = Array.from({ length: 40 }, (_, i) => ({ damage_multiplier_against_shields: i, note: i ? "ok" : "x".repeat(200) }));
  expect(columnLayout(rows, ["damage_multiplier_against_shields", "note"])).toEqual([{ width: 12, number: true }, { width: 5, number: false }]);
});

it("applies inclusive dates and multiple rules only where fields exist", () => {
  const f = { date: "date", from: "2026-12-02", to: "2026-12-02", rules: [{ field: "version", value: "2" }, { field: "gpu", value: "A" }] };
  expect(applyFilters(samples, f)).toEqual([samples[2]]);
  const other = [{ count: 2 }];
  expect(applyFilters(other, f)).toBe(other);
});

it("loads legacy configurations and formats units without changing the samples", () => {
  const w = widgetConfig('{"title":"Time","unit":"ms","decimals":2}');
  expect(w.series).toEqual([]);
  expect(formatValue(10.25, w)).toBe((10.25).toLocaleString() + " ms");
  expect(formatValue(0.24, { ...w, unit: "Fraction to %", decimals: 0 })).toBe("24%");
});

it.each(["Bearer", "X-API-Key"] as const)("sends %s only to the explicitly connected address", async (auth) => {
  const fetcher = vi.fn(async (_url: string, _init: RequestInit) => Response.json(samples));
  vi.stubGlobal("fetch", fetcher);
  const url = "https://example.org/feed";
  const [source, setSource] = createSignal({ ...newSource(), kind: "Live JSON" as const, auth, text: url });
  const [secret, setSecret] = createSignal("");
  const dispose = createRoot((dispose) => {
    createReading({ active: () => true } as ChannelContext, source, (address) => address === url && secret());
    return dispose;
  });
  try {
    expect(fetcher).not.toHaveBeenCalled();
    setSecret("local-only");
    expect(fetcher).toHaveBeenCalledTimes(1);
    const init = fetcher.mock.calls[0][1];
    expect(init.credentials).toBe("omit");
    expect(init.redirect).toBe("error");
    expect(new Headers(init.headers).get(auth === "Bearer" ? "Authorization" : auth))
      .toBe(auth === "Bearer" ? "Bearer local-only" : "local-only");
    expect(JSON.stringify(source())).not.toContain("local-only");
    setSource({ ...source(), text: "https://example.org/changed" });
    expect(init.signal?.aborted).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);
  } finally {
    dispose();
    vi.unstubAllGlobals();
  }
});

it("keeps raw series aligned when repeated labels have missing values", () => {
  const w = { ...frame, series: ["physics"], measure: "Values" as const };
  const data = [{ date: "Sat", physics: 5 }, { date: "Sat", frame: 11, physics: 7 }];
  expect(alignSeries(seriesOf(data, w), w).map((r) => r.values)).toEqual([[null, 5], [11, 7]]);
});
