// One search for documentation (code/docsSearch.ts): the channels first, then the web, cut into short passages.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearBuffer } from "../../../../src/plugins/builtin/code/docsBuffer";
import { searchDocs, type WrittenDocs } from "../../../../src/plugins/builtin/code/docsSearch";
import type { ReferenceText } from "../../../../src/plugins/types";

const web = vi.hoisted(() => ({ search: vi.fn(), read: vi.fn() }));
vi.mock("../../../../src/core/webSearch", () => ({ webSearch: web.search, webRead: web.read }));

const wanted = (text: string) => ({ key: text, query: text, words: text.split(" ") });
const channel = (id: number, pages: Record<string, ReferenceText | Error>): WrittenDocs => ({
  channel: id, search: async () => Object.keys(pages).map((item) => ({ id: item, title: item })),
  read: async (item) => {
    const page = pages[item];
    if (page instanceof Error) throw page;
    return page;
  },
});
const search = (text: string, written: WrittenDocs[] = [], onWeb = true) => searchDocs(wanted(text), { workspaceId: "w", written, web: onWeb });
const guide = { title: "Guide", text: "# Guide\n\n## Resources\n\ncreateResource loads data, refetch loads it again.\n\n## Weather\n\nIt rains a lot around here in the autumn, as everyone knows." };

beforeEach(async () => {
  await clearBuffer();
  web.search.mockReset().mockResolvedValue({ results: [], answers: [], suggestions: [] });
  web.read.mockReset().mockResolvedValue({ url: "", text: "", truncated: false });
});

describe("the channels", () => {
  it("answer alone when they say enough", async () => {
    const { passages, problem } = await search("createResource refetch", [channel(5, { "page:1": guide })]);
    expect(problem).toBeUndefined();
    expect(passages[0]).toMatchObject({ key: "5/page:1", from: "Guide", at: { channel: 5, item: "page:1", section: null } });
    expect(web.search).not.toHaveBeenCalled();
  });

  it("give the sections that fit of a long page, and say when a page is from the web", async () => {
    const long = { ...guide, text: guide.text.replace("a lot", "a lot ".repeat(400)), web: "https://x.dev/guide" };
    const { passages } = await search("createResource", [channel(5, { "page:1": long })]);
    expect(passages).toMatchObject([{
      key: "5/page:1\nResources", from: "Guide > Resources", text: "## Resources\n\ncreateResource loads data, refetch loads it again.",
      at: { channel: 5, item: "page:1", section: "Resources" }, web: "https://x.dev/guide",
    }]);
  });

  it("give their words without the addresses of links and pictures", async () => {
    const linked = { title: "Guide", text: "Use [createResource](https://x.dev/a/very/long/address) here. ![A picture](mwc:1)" };
    const { passages } = await search("createResource", [channel(5, { "page:1": linked })]);
    expect(passages[0].text).toBe("Use createResource here.");
  });

  it("are passed over where they can't be read", async () => {
    const broken: WrittenDocs = { channel: 6, search: () => Promise.reject(new Error("no")), read: async () => null };
    const { passages } = await search("createResource", [broken, channel(5, { gone: new Error("away"), "page:1": guide })], false);
    expect(passages.map(({ from }) => from)).toEqual(["Guide"]);
  });
});

describe("the web", () => {
  const results = (...urls: string[]) => web.search.mockResolvedValue({ results: urls.map((url) => ({ title: `At ${url}`, url, snippet: "About createStore" })), answers: [], suggestions: [] });

  it("is asked when they say too little, and only where it may be", async () => {
    results("https://a.dev/x");
    web.read.mockResolvedValue({ url: "https://a.dev/x", text: "# install\ncreateStore makes a store.", truncated: false });
    const written = [channel(5, { "page:1": guide })];
    expect((await search("solid createStore reconcile", written, false)).passages).toEqual([]);
    expect(web.search).not.toHaveBeenCalled();

    const { passages } = await search("solid createStore reconcile", written);
    expect(web.search.mock.calls[0].slice(0, 2)).toEqual([{ query: "solid createStore reconcile documentation" }, "w"]);
    expect(passages).toMatchObject([{ key: "web https://a.dev/x", from: "At https://a.dev/x", text: "# install\ncreateStore makes a store.", web: "https://a.dev/x" }]);
  });

  it("is asked once for the same thing", async () => {
    results("https://a.dev/x");
    web.read.mockResolvedValue({ url: "", text: "createStore", truncated: false });
    await search("createStore");
    await search("createStore");
    expect([web.search, web.read].map((asked) => asked.mock.calls.length)).toEqual([1, 1]);
  });

  it("does with the pages it can read", async () => {
    results("https://a.dev/x", "https://b.dev/y", "https://c.dev/z");
    web.read.mockImplementation(async (url: string) => {
      if (url.includes("a.dev")) throw new Error("403");
      return { url, text: url.includes("b.dev") ? " " : "createStore", truncated: false };
    });
    expect((await search("createStore")).passages.map((passage) => passage.web)).toEqual(["https://c.dev/z"]);
  });

  it("says why it couldn't be asked, beside what the channels have", async () => {
    web.search.mockRejectedValue(new Error("Nothing here can search the web."));
    const { passages, problem } = await search("createResource and more words", [channel(5, { "page:1": guide })]);
    expect(passages).toHaveLength(1);
    expect(problem).toBe("Nothing here can search the web.");
    web.search.mockResolvedValue({ results: [], answers: [], suggestions: [] });
    expect((await search("nowhere")).problem).toBe('The web search found nothing about "nowhere".');
  });

  it("goes by the order of the search, and lets no page take all the places", async () => {
    const names = ["https://zod.dev/api", "https://wiki.dev/General_Zod", "https://a.dev/zod", "https://b.dev/zod", "https://c.dev/zod"];
    web.search.mockResolvedValue({ results: names.map((url) => ({ title: url.includes("wiki") ? "General Zod" : "Docs", url, snippet: "zod zod" })), answers: [], suggestions: [] });
    web.read.mockImplementation(async (url: string) => ({ url, truncated: false, text: Array.from({ length: url.includes("wiki") ? 12 : 1 }, () => `zod ${"Zod is a villain. ".repeat(80)}`).join("\n\n") }));
    const { passages } = await search("zod");
    expect(web.read.mock.calls.map(([url]) => url)).toEqual(names.slice(0, 4));
    expect(new Set(passages.slice(0, 6).map((passage) => passage.web))).toEqual(new Set(names.slice(0, 4)));
    expect(passages).toHaveLength(8);
  });

  it("isn't read where it is about something else, nor is that remembered", async () => {
    const shops = [["Solid", "https://shop.dev/solid"], ["TV today", "https://tv.dev"]].map(([title, url]) => ({ title, url, snippet: "Buy it." }));
    web.search.mockResolvedValue({ results: shops, answers: [], suggestions: [] });
    expect(await search("solid-js createStore")).toEqual({ passages: [], problem: 'The web search found nothing about "solid-js createStore".' });
    expect(web.read).not.toHaveBeenCalled();
    web.search.mockResolvedValue({ results: [...shops, { title: "Stores", url: "https://docs.dev/solid-js", snippet: "" }], answers: [], suggestions: [] });
    web.read.mockResolvedValue({ url: "", text: "createStore makes a store.", truncated: false });
    expect((await search("solid-js createStore")).passages).toHaveLength(1);
    expect(web.read.mock.calls.map(([url]) => url)).toEqual(["https://docs.dev/solid-js"]);
  });

  it("stops when it is told to", async () => {
    const stop = new AbortController();
    web.search.mockImplementation(async () => {
      stop.abort();
      return { results: [{ title: "x", url: "https://a.dev", snippet: "" }], answers: [], suggestions: [] };
    });
    await expect(searchDocs(wanted("x"), { workspaceId: "w", written: [], web: true, signal: stop.signal })).rejects.toThrow();
    expect(web.read).not.toHaveBeenCalled();
  });
});
