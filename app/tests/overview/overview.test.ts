import { describe, expect, it } from "vitest";
import { ApiClient } from "../../src/api/client";
import type { Row } from "../../src/api/types";
import { MockTransport } from "../../src/mock/transport";
import { changeTimes, tableReader } from "../../src/overview/data";
import { card, keepPlaces, label, layoutWeb, placeLabels } from "../../src/overview/layout";
import { channelLinks, edgesOf, reason } from "../../src/overview/links";
import { addIssue, addTask } from "../../src/plugins/builtin/tasks/data";
import { tasksOverview } from "../../src/plugins/builtin/tasks/overview";
import { nextLook } from "../../src/overview/saved";
import { pageWeb, unlinkedPages } from "../../src/plugins/builtin/docs/pageWeb";
import { treeRows, type Entry } from "../../src/plugins/builtin/files/data";
import { filesOverview } from "../../src/plugins/builtin/files/overview";
import type { OverviewContext } from "../../src/plugins/types";
import { MockBackend } from "../../src/system/backend";
import { tasks } from "../../src/system/tasks";

describe("links between channels", () => {
  it("counts links in text, markdown, JSON and the web form, to other channels of the workspace only", () => {
    const found = channelLinks([
      "see [the bug](makework://w/2/task/7), or makework://w/2.",
      JSON.stringify({ link: "https://app.makework.dev/open/w/3" }),
      "makework://w/1 makework://other/2",
    ].map((text, i) => ({ text, in: () => ({ title: `m${i}` }) })), "w", 1);
    expect(found.map((l) => [l.to, l.target?.id, l.in?.title])).toEqual([[2, 7, "m0"], [2, undefined, "m0"], [3, undefined, "m1"]]);
  });

  it("joins both directions into one edge and leaves out channels that aren't there", () => {
    const links = [{ from: 1, to: 2 }, { from: 1, to: 9 }, { from: 2, to: 1 }];
    expect(edgesOf([1, 2], links)).toEqual([{ a: 1, b: 2, links: [links[0], links[2]] }]);
  });

  it("says why two are joined: the one thing by name, else how many of what", () => {
    const task = (id: number) => ({ from: 1, to: 2, target: { kind: "task", id } });
    const why = (links: Parameters<typeof edgesOf>[1]) => reason(edgesOf([1, 2], links)[0], (_, t) => (t.id === 7 ? "Paint the door" : undefined));
    expect(why([task(7), task(7)])).toBe("Paint the door");
    expect(why([task(8)])).toBe("1 task");
    expect(why([task(7), task(8), { from: 2, to: 1 }])).toBe("2 tasks, 1 link");
    expect(why([{ from: 1, to: 2, in: { title: "Read this first" } }])).toBe("Read this first");
    expect(why([{ from: 2, to: 1, relation: "sub-page" }])).toBe("sub-page");
  });
});

describe("the web's layout", () => {
  const ids = Array.from({ length: 60 }, (_, i) => i + 1);
  const edges = ids.slice(1, 40).map((id) => ({ a: Math.floor(id / 3) + 1, b: id, links: [] })).filter((e) => e.a !== e.b);

  it("places every channel without overlaps, the same way each time", () => {
    const places = layoutWeb(ids, edges);
    expect(places.size).toBe(ids.length);
    const all = [...places.values()];
    const overlaps = all.flatMap((p, i) => all.slice(i + 1).filter((q) => Math.abs(p.x - q.x) < card.width && Math.abs(p.y - q.y) < card.height));
    expect(overlaps).toEqual([]);
    expect(layoutWeb(ids, edges)).toEqual(places);
    for (const at of placeLabels(edges, places).values())
      expect(all.some((p) => Math.abs(p.x + card.width / 2 - at.x) < (card.width + label.width) / 2 && Math.abs(p.y + card.height / 2 - at.y) < (card.height + label.height) / 2)).toBe(false);
  });

  it("has a place for a workspace without links, and for none", () => {
    expect(layoutWeb([1, 2, 3], []).size).toBe(3);
    expect(layoutWeb([], []).size).toBe(0);
  });
});

describe("what channel types tell about a channel", () => {
  it("sorts tasks into open tasks, open issues and done, without changing the board", async () => {
    const backend = new MockBackend();
    backend.load(tasks);
    const api = new ApiClient(new MockTransport(backend)).plugin("tasks");
    await addTask(api, 1, "Paint", null);
    await addIssue(api, 1, { title: "Crash", severity: "high", steps: "" });
    await addTask(api, 2, "Elsewhere", null);
    const overview = await tasksOverview({ rows: tableReader(api, 1, new Map()) } as OverviewContext);
    expect(overview.content.map((g) => [g.title, g.items.map((i) => i.title)])).toEqual([["Open issues", ["Crash"]], ["Open tasks", ["Paint"]], ["Done", []]]);
    expect(overview.stats.slice(0, 2)).toEqual([{ value: 1, label: "open task" }, { value: 1, label: "open issue" }]);

    await tasksOverview({ rows: tableReader(api, 3, new Map()) } as OverviewContext);
    expect(await api.read("tasks_columns", { channel_id: 3 })).toEqual([]);
  });

  it("leaves out files in a deleted folder", async () => {
    const row = (id: number, parent_id: number | null, kind: string, deleted = false) =>
      ({ id, parent_id, kind, deleted, name: `n${id}`, mime: "", size: 10, author_id: 5, created_at: "2026-01-01T00:00:00Z" }) as Row;
    const rows = [row(1, null, "folder", true), row(2, 1, "file"), row(3, null, "file")];
    const overview = await filesOverview({ rows: async () => rows } as unknown as OverviewContext);
    expect(overview.content[0].items.map((i) => i.title)).toEqual(["n3"]);
    expect(overview.members).toEqual([{ userId: 5, count: 1 }]);
  });
});

describe("docs pages as a web", () => {
  it("joins sub-pages to their page and pages to those they link to", () => {
    const row = (id: number, parent_id: number | null, title: string, body: string) =>
      ({ id, parent_id, title, body, author_id: 1, updated_by: 2, updated_at: "2026-01-01T00:00:00Z" }) as Row;
    const { subjects, links } = pageWeb([
      row(1, null, "Welcome", "# Start\n\nSee **[Setup](makework://w/5/page/2)** first.\n```\n# not a heading\n```"),
      row(2, 1, "Setup", "makework://w/6/page/1"),
    ], "w", 5);
    expect(links.map((l) => [l.from, l.to, l.relation, l.in?.title])).toEqual([[1, 2, undefined, "See Setup first."], [2, 1, "sub-page", "Sub-page of Welcome"]]);
    expect(subjects[0].summary?.content[0]).toMatchObject({ title: "Headings", items: [{ title: "Start" }] });
  });
});

describe("the files tree", () => {
  it("shows the entries of open folders under them, and a folder inside a closed one not at all", () => {
    const entry = (id: number, kind: Entry["kind"]) => ({ id, kind }) as Entry;
    const inside = new Map([[1, [entry(2, "folder"), entry(3, "file")]], [2, [entry(4, "file")]]]);
    const shown = (...open: number[]) => treeRows([entry(1, "folder"), entry(5, "file")], inside, (id) => open.includes(id)).map((r) => [r.entry.id, r.depth]);
    expect(shown(1, 2)).toEqual([[1, 0], [2, 1], [4, 2], [3, 1], [5, 0]]);
    expect(shown(2)).toEqual([[1, 0], [5, 0]]);
  });
});

describe("cards the member arranged", () => {
  it("stay put, and new ones go in a free place by what they are linked to", () => {
    const kept = new Map([[1, { x: 0, y: 0 }], [2, { x: 900, y: 0 }], [9, { x: 5, y: 5 }]]);
    const places = keepPlaces([1, 2, 3, 4], [{ a: 2, b: 3 }], kept);
    expect([places.get(1), places.get(2), places.has(9)]).toEqual([kept.get(1), kept.get(2), false]);
    expect(Math.abs(places.get(3)!.x - 900)).toBeLessThan(card.width * 2);
    const all = [...places.values()];
    for (const [i, p] of all.entries()) for (const q of all.slice(i + 1))
      expect(Math.abs(p.x - q.x) >= card.width || Math.abs(p.y - q.y) >= card.height).toBe(true);
  });
});

describe("what changed", () => {
  it("takes each row's last accepted change, never one from the future", () => {
    const commit = (time: number, id: number, rejected: string | null = null, ext = "chat") =>
      ({ commit: { time, ops: [{ ext, table: "chat_messages", kind: "update" as const, id }] }, rejected });
    const times = changeTimes([commit(20, 1), commit(10, 1), commit(30, 1, "no"), commit(5, 2, null, "tasks"), commit(Date.now() + 1e9, 3)], new Set(["chat"]));
    expect([times.get("chat_messages:1"), times.has("chat_messages:2")]).toEqual([20, false]);
    expect(times.get("chat_messages:3")).toBeLessThanOrEqual(Date.now());
  });

  it("counts from the end of the last visit; coming back soon goes on with it", () => {
    const minute = 60_000;
    expect(nextLook(null, 100)).toEqual({ since: 100, until: 100 });
    expect(nextLook({ since: 5, until: 10 * minute }, 20 * minute)).toEqual({ since: 5, until: 20 * minute });
    expect(nextLook({ since: 5, until: 10 * minute }, 200 * minute)).toEqual({ since: 10 * minute, until: 200 * minute });
  });

  it("finds the pages no other page links to", () => {
    const pages = [1, 2, 3].map((id) => ({ id, name: `p${id}`, icon: "", subtitle: "" }));
    expect(unlinkedPages(pages, [{ from: 1, to: 2 }, { from: 3, to: 1, relation: "sub-page" }, { from: 3, to: 3 }]).map((p) => p.id)).toEqual([1, 3]);
  });
});
