import { describe, expect, it } from "vitest";
import { crawl, type CrawlOptions, type FetchedPage } from "../../../../src/plugins/builtin/docs/clone/crawl";

const area = { host: "a.dev", prefix: "/docs" };
const at = (path: string) => `https://a.dev/docs${path}`;
// A site as its pages and what they link to; a page's HTML is its links.
function site(links: Record<string, string[]>, fail: (address: string, time: number) => string | null = () => null) {
  const asked: string[] = [];
  const kept: string[] = [];
  const waits: number[] = [];
  const page = (address: string): FetchedPage => ({ url: address, html: (links[address.slice(at("").length)] ?? []).map(at).join(" ") });
  const run = (options: Partial<CrawlOptions> = {}) => crawl({
    start: page(at("")), area, limit: 100, wait: async (ms) => void waits.push(ms),
    fetch: async (address) => {
      asked.push(address);
      const why = fail(address, asked.filter((a) => a === address).length);
      if (why) throw new Error(why);
      return page(address);
    },
    take: async (p, key) => {
      kept.push(key.slice("a.dev/docs".length) || "/");
      return p.html.split(" ").filter(Boolean);
    },
    ...options,
  });
  return { asked, kept, waits, run };
}

describe("crawl", () => {
  it("takes every page once, closest first, and stays in the area", async () => {
    const s = site({ "": ["/a", "/b", "/a/#part", "/../blog"], "/a": ["/c", "", "/b/"], "/c": ["/a"] });
    expect(await s.run()).toMatchObject({ taken: 4, failed: 0, refused: 0, left: 0 });
    expect(s.kept).toEqual(["/", "/a", "/b", "/c"]);
    expect(s.asked).toHaveLength(3);
  });

  it("stops at the limit and says how many are left", async () => {
    const s = site({ "": ["/1", "/2", "/3", "/4", "/5", "/6", "/7"] });
    expect(await s.run({ limit: 4 })).toMatchObject({ taken: 4, left: 4 });
    expect(s.asked).toHaveLength(3);
  });

  it("takes only the page itself when alone", async () => {
    const s = site({ "": ["/a"] });
    expect(await s.run({ alone: true, more: async () => [at("/b")] })).toMatchObject({ taken: 1, left: 0 });
    expect(s.asked).toEqual([]);
  });

  it("waits longer each time a busy site says so, then goes on alone", async () => {
    const s = site({ "": ["/a", "/b"] }, (address, time) => (address.endsWith("/a") && time < 3 ? "The site answered 429." : null));
    expect(await s.run()).toMatchObject({ taken: 3, failed: 0 });
    expect(s.waits).toEqual([5000, 10_000]);
  });

  it("gives up on a page that is gone at once, and on a broken one after a few tries", async () => {
    const s = site({ "": ["/gone", "/broken", "/ok"] }, (address) => (address.endsWith("/gone") ? "The site answered 404." : address.endsWith("/broken") ? "socket hang up" : null));
    expect(await s.run()).toMatchObject({ taken: 2, failed: 2 });
    expect(s.asked.filter((a) => a.endsWith("/gone"))).toHaveLength(1);
    expect(s.asked.filter((a) => a.endsWith("/broken"))).toHaveLength(4);
  });

  it("leaves out what the site refuses, and reads the sitemap once the links end", async () => {
    const s = site({ "": ["/a", "/secret"] });
    const result = await s.run({ allows: (address) => !address.includes("secret"), more: async () => [at("/hidden"), at("/a")] });
    expect(result).toMatchObject({ taken: 3, refused: 1 });
    expect(s.kept).toEqual(["/", "/a", "/hidden"]);
  });

  it("remembers pages that moved, and doesn't follow one out of the area", async () => {
    const s = site({ "": ["/old", "/away"] });
    const result = await s.run({ fetch: async (address) => ({ url: address.endsWith("/old") ? at("/new") : "https://b.dev/", html: "" }) });
    expect(s.kept).toEqual(["/", "/new"]);
    expect(result.moved.get("a.dev/docs/old")).toBe("a.dev/docs/new");
  });

  it("stops when cancelled", async () => {
    const stop = new AbortController();
    const s = site({ "": ["/a", "/b", "/c", "/d", "/e", "/f"] });
    await expect(s.run({ signal: stop.signal, atOnce: 1, onProgress: (taken) => taken === 3 && stop.abort() })).rejects.toThrow();
    expect(s.kept).toHaveLength(3);
  });
});
