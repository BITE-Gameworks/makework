import { describe, expect, it } from "vitest";
import { ApiClient } from "../../../../src/api/client";
import { MockTransport } from "../../../../src/mock/transport";
import { MockBackend } from "../../../../src/system/backend";
import { declaredManifestFromRow, declaredPlugin, resolveDeclared } from "../../../../src/system/declared";
import type { ClientPlugin } from "../../../../src/plugins/types";
import manifest from "../../../../src/plugins/builtin/dashboard/manifest.json";
import { createRoot, createSignal } from "solid-js";
import { vi } from "vitest";
import type { ChannelContext } from "../../../../src/plugins/types";
import {
  feedUrl, filtered, movePosition, newSource, newWidget, records, selectPath, snapshot, sourcesTable,
  summarize, widgetConfig, widgetsTable,
} from "../../../../src/plugins/builtin/dashboard/model";
import { socialsDatasets } from "../../../../src/plugins/builtin/socials/datasets";
import { addStarter, removeStarter, startersOf } from "../../../../src/plugins/builtin/dashboard/starters";
import { createReading } from "../../../../src/plugins/builtin/dashboard/source";

describe("dashboard", () => {
  it("keeps board columns with zero counts until hidden", () => {
    const widget = { ...newWidget(), group: "status" };
    const rows = [{ status: "Done" }];
    const labels = ["Doing", "Done"];
    expect(summarize(rows, widget, labels)).toEqual([{ label: "Doing", value: 0 }, { label: "Done", value: 1 }]);
    expect(summarize(rows, { ...widget, showEmpty: false }, labels)).toEqual([{ label: "Done", value: 1 }]);
  });

  it("keeps source references, widget settings and position scoped to a channel", async () => {
    const declared = declaredManifestFromRow({ manifest: JSON.stringify(resolveDeclared({ manifest } as unknown as ClientPlugin)) });
    const backend = new MockBackend();
    backend.load(declaredPlugin(declared!));
    const api = new ApiClient(new MockTransport(backend)).plugin("dashboard");
    const source = { channel_id: 7, uid: "abc", config: JSON.stringify({ ...newSource(), kind: "JSON", text: "[1,2]" }) };
    await api.insert(sourcesTable, source);
    const config = JSON.stringify({ ...newWidget(), source: source.uid });
    const id = await api.insert(widgetsTable, { channel_id: 7, config, position: 1 });
    await api.update(widgetsTable, { position: 1.5 }, { id });
    expect(await api.read(widgetsTable, { channel_id: 7 })).toMatchObject([{ position: 1.5, config }]);
    expect(await api.read(sourcesTable, { channel_id: 8 })).toEqual([]);
    await api.delete(widgetsTable, { id });
    expect(await api.read(widgetsTable)).toEqual([]);
  });

  it("plots CSV values, including quoted labels, negative numbers and missing observations", () => {
    const rows = records(snapshot({ ...newSource(), kind: "CSV", text: 'suite,failed\n"a,b",3\n"a,b",\n"a,b",-1\nother,5' }));
    const widget = { ...newWidget(), group: "suite", value: "failed", filter: "suite", match: "a,b" };
    expect(summarize(rows, widget)).toEqual([{ label: "a,b", value: 3 }, { label: "other", value: 1 }]);
    expect(summarize(filtered(rows, widget), { ...widget, measure: "Average" })).toEqual([{ label: "a,b", value: 1 }]);
    expect(summarize(rows, { ...widget, view: "Number", measure: "Sum" })[0].value).toBe(7);
    expect(summarize([], { ...widget, view: "Number" })[0].value).toBe(0);
  });

  it("selects nested JSON and preserves ungrouped values", () => {
    const input = { data: { items: [{ x: 3, y: 6 }, { x: 3, y: 4 }] } };
    const rows = records(selectPath(input, "data.items"));
    const points = summarize(rows, { ...newWidget(), group: "x", value: "y", measure: "Values", view: "Scatter" });
    expect(points.map((p) => p.value)).toEqual([6, 4]);
    expect(() => selectPath(input, "__proto__")).toThrow();
    expect(() => feedUrl("http://example.org")).toThrow();
    expect(() => feedUrl("https://user:secret@example.org")).toThrow();
  });

  it("moves widgets across a row and clamps settings from peers", () => {
    const tiles = [1, 2, 3].map((position) => ({ position }));
    expect(movePosition(tiles, 0, 1)).toBe(2.5);
    expect(movePosition(tiles, 2, 0)).toBe(0);
    expect(widgetConfig('{"width":10,"start":9,"height":-1}')).toMatchObject({ width: 10, start: 3, height: 2 });
  });

  it("reads only a connected feed and stops polling when hidden or the URL changes", async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn(async () => Response.json([{ value: 10 }]));
    vi.stubGlobal("fetch", fetcher);
    const [active, show] = createSignal(true);
    const [allowed, allow] = createSignal(false);
    const [url, change] = createSignal("https://example.org/feed");
    const dispose = createRoot((dispose) => {
      createReading({ active } as ChannelContext, () => ({ ...newSource(), kind: "Live JSON", text: url(), seconds: 30 }),
        (address) => allowed() && address === "https://example.org/feed");
      return dispose;
    });
    try {
      expect(fetcher).not.toHaveBeenCalled();
      allow(true);
      await vi.advanceTimersByTimeAsync(31000);
      expect(fetcher).toHaveBeenCalledTimes(2);
      show(false);
      await vi.advanceTimersByTimeAsync(31000);
      expect(fetcher).toHaveBeenCalledTimes(2);
      change("https://example.org/other");
      show(true);
      expect(fetcher).toHaveBeenCalledTimes(2);
    } finally {
      dispose();
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it("starts from a channel with its data and graphs as one change, and takes them back", async () => {
    const declared = declaredManifestFromRow({ manifest: JSON.stringify(resolveDeclared({ manifest } as unknown as ClientPlugin)) });
    const backend = new MockBackend();
    backend.load(declaredPlugin(declared!));
    const api = new ApiClient(new MockTransport(backend)).plugin("dashboard");
    const listed = [
      { channelId: 4, key: "days", label: "social · Accounts by day", widgets: socialsDatasets.days.widgets }, { channelId: 4, key: "posts", label: "social · Posts", widgets: socialsDatasets.posts.widgets },
      { channelId: 5, key: "work", label: "tasks · Tasks" },
    ];
    const [starter, ...others] = startersOf(listed, []);
    expect(others).toEqual([]);
    expect(startersOf(listed, [{ channelId: 4, key: "days" }])).toEqual([]);
    const added = await addStarter(api, 7, starter, 0);
    const sources = await api.read(sourcesTable, { channel_id: 7 });
    const widgets = await api.read(widgetsTable, { channel_id: 7 });
    expect(sources.map((r) => r.id)).toEqual(added.sources);
    expect(widgets).toHaveLength(starter.sets.flatMap((s) => s.widgets!).length);
    for (const row of widgets) expect(sources.map((r) => r.uid)).toContain(widgetConfig(row.config).source);
    await removeStarter(api, added);
    expect(await api.read(widgetsTable)).toEqual([]);
    expect(await api.read(sourcesTable)).toEqual([]);
  });
});
