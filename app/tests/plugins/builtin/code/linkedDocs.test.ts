// The documentation linked to a code view (code/linkedDocs.ts): read when it is needed, and again when it changed.
import { createRoot, createSignal } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setAiEnabled, setAiKindOn } from "../../../../src/core/ai";
import { changeDocs } from "../../../../src/plugins/builtin/code/docsChoice";
import { createLinkedDocs, type LinkedDocs } from "../../../../src/plugins/builtin/code/linkedDocs";
import type { ChannelContext, ReferenceItem, ReferenceText } from "../../../../src/plugins/types";

const page = (id: string, title = id): ReferenceItem => ({ id, parentId: null, title, icon: "docs-page", text: true });
const tick = (item: string, section: string | null = null, channel = 5) => ({ channel, item, section, title: item });

let texts: Map<string, ReferenceText | null | Error>;
let changed: () => void;
let dispose: () => void;
let places = 0;
const list = vi.fn(async (_channel: number, inside?: string): Promise<ReferenceItem[]> =>
  (inside ? [page("site:7:a")] : [page("page:1"), { ...page("site:7"), text: false, more: true }]));
const read = vi.fn(async (_channel: number, id: string) => {
  const text = texts.get(id) ?? null;
  if (text instanceof Error) throw text;
  return text;
});
const [active, setActive] = createSignal(true);
const [sending, setSending] = createSignal(false);
const [channels, setChannels] = createSignal([{ id: 5, name: "handbook", category: "", icon: "channel-docs" }]);

function open(): { docs: LinkedDocs; place: string } {
  const place = `w:${++places}`;
  const references = { channels, list, read, watch: (_id: number, refresh: () => void) => ((changed = refresh), () => {}), open: () => {} };
  const docs = createRoot((stop) => {
    dispose = stop;
    return createLinkedDocs({ references, active } as unknown as ChannelContext, place, sending);
  });
  return { docs, place };
}
const settled = () => vi.advanceTimersByTimeAsync(200);

beforeEach(() => {
  vi.useFakeTimers();
  setAiEnabled(true);
  texts = new Map([["page:1", { title: "Guide", text: "# Guide\n\n## First\n\na\n\n## Second\n\nb" }], ["site:7:a", { title: "React: A", text: "text" }]]);
  list.mockClear();
  read.mockClear();
  setActive(true);
  setSending(false);
  setChannels([{ id: 5, name: "handbook", category: "", icon: "channel-docs" }]);
});
afterEach(() => {
  dispose();
  vi.useRealTimers();
});

describe("a code view's linked documentation", () => {
  it("is read once the panel shows it: lists that are folded out, and pages that are ticked or folded out", async () => {
    const { docs, place } = open();
    docs.connect(5, true);
    changeDocs(place, { ticks: [tick("site:7:a")] });
    await settled();
    expect([list, read].map((reads) => reads.mock.calls.length)).toEqual([0, 0]);

    docs.toggle();
    await settled();
    expect(docs.linked().map((c) => c.name)).toEqual(["handbook"]);
    expect(list.mock.calls).toEqual([[5]]);
    expect(read.mock.calls).toEqual([[5, "site:7:a"]]);
    expect(Array.isArray(docs.listed(5)) && docs.listed(5)).toHaveLength(2);
    expect(docs.listed(5, "site:7")).toBeUndefined();

    docs.fold("5/site:7");
    docs.fold("5/page:1");
    expect(docs.sections(5, "page:1")).toBeUndefined();
    await settled();
    expect(list).toHaveBeenLastCalledWith(5, "site:7");
    expect(docs.listed(5, "site:7")).toHaveLength(1);
    expect((docs.sections(5, "page:1") as { title: string }[]).map((s) => s.title)).toEqual(["First", "Second"]);
  });

  it("goes to suggestions with the panel closed too, as it is now", async () => {
    const { docs, place } = open();
    docs.connect(5, true);
    changeDocs(place, { ticks: [tick("page:1", "First")], limit: 70 });
    setSending(true);
    await settled();
    expect(docs.given()).toMatchObject({ passages: [{ from: "Guide > First", text: "## First\n\na" }], limit: 70 });

    texts.set("page:1", { title: "Manual", text: "# Manual\n\n## First\n\nnew" });
    changed();
    changed();
    await settled();
    expect(read).toHaveBeenCalledTimes(2);
    expect(docs.given().passages).toMatchObject([{ from: "Manual > First", text: "## First\n\nnew" }]);

    texts.set("page:1", { title: "Manual", text: "# Manual\n\n## Other\n\nnew" });
    changed();
    await settled();
    expect(docs.passages()).toMatchObject([{ from: "page:1 > First", missing: "gone" }]);
    setSending(false);
    expect(docs.given().passages).toEqual([]);
  });

  it("isn't read while the view is hidden, and once when it shows again", async () => {
    const { docs, place } = open();
    docs.connect(5, true);
    changeDocs(place, { ticks: [tick("page:1")] });
    setSending(true);
    await settled();
    setActive(false);
    for (let i = 0; i < 3; i++) {
      changed();
      await settled();
    }
    expect(read).toHaveBeenCalledTimes(1);
    setActive(true);
    await settled();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("is tried again after a while when it can't be read, and gone with its page or channel", async () => {
    texts.set("page:1", new Error("not here"));
    const { docs, place } = open();
    docs.connect(5, true);
    changeDocs(place, { ticks: [tick("page:1"), tick("page:9"), tick("page:1", null, 8)] });
    setSending(true);
    await settled();
    expect(docs.passages().map((p) => p.missing)).toEqual(["away", "gone", "gone"]);
    texts.set("page:1", { title: "Guide", text: "a" });
    await vi.advanceTimersByTimeAsync(31_000);
    expect(docs.passages()[0]).toMatchObject({ text: "a" });
    setChannels([]);
    expect(docs.passages().map((p) => p.missing)).toEqual(["gone", "gone", "gone"]);
  });

  it("has no panel and reads nothing for it without language models, and is back as it was with them", async () => {
    const { docs, place } = open();
    docs.connect(5, true);
    changeDocs(place, { ticks: [tick("page:1")] });
    docs.toggle();
    await settled();
    expect([docs.open(), read.mock.calls.length]).toEqual([true, 1]);
    for (const [off, on] of [[() => setAiEnabled(false), () => setAiEnabled(true)], [() => setAiKindOn("text", false), () => setAiKindOn("text", true)]]) {
      off();
      const reads = read.mock.calls.length + list.mock.calls.length;
      changed();
      await settled();
      expect([docs.open(), read.mock.calls.length + list.mock.calls.length]).toEqual([false, reads]);
      on();
      await settled();
      expect(docs.open()).toBe(true);
      expect(docs.passages()).toMatchObject([{ from: "Guide" }]);
    }
  });

  it("looks through every site while searching, and forgets a channel that is disconnected", async () => {
    const { docs } = open();
    docs.connect(5, true);
    docs.toggle();
    docs.setQuery("a");
    await settled();
    expect(list.mock.calls).toEqual([[5], [5, "site:7"]]);
    docs.fold("5/page:1");
    docs.connect(5, false);
    expect([docs.linked(), docs.unfolded("5"), docs.unfolded("5/page:1")]).toEqual([[], false, false]);
  });
});
