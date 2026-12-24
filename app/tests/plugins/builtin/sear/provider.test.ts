import { describe, expect, it, vi } from "vitest";
import { typedAddress } from "../../../../src/core/searchResults";
import { searPlugin } from "../../../../src/plugins/builtin/sear";
import { searProvider as provider } from "../../../../src/plugins/builtin/sear/provider";
import { registerBuiltIn, searchProviders } from "../../../../src/plugins/registry";
import type { SearchContext } from "../../../../src/plugins/types";

// Its views need a browser.
vi.mock("../../../../src/plugins/builtin/sear/SearchView", () => ({ default: () => null }));
vi.mock("../../../../src/plugins/builtin/sear/server", () => ({ serverSetting: { key: "server", type: "heading", label: "On this computer" } }));

const contextFor = (address: string, answer: () => Response) => {
  const fetch = vi.fn<SearchContext["fetch"]>(async () => answer());
  return { context: { setting: (key: string) => (key === "address" ? address : undefined), secret: async () => null, fetch } satisfies SearchContext, fetch };
};

describe("Sear", () => {
  it("is a plugin the app takes, offering search to the rest of it", () => {
    registerBuiltIn(searPlugin);
    expect(searchProviders().map((p) => p.plugin.id)).toContain("makework.sear");
  });

  it("has a version of its own, written like the app's", () => {
    expect(searPlugin.manifest.version).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it("searches a SearXNG server of the person's own, once there is one", async () => {
    expect(provider.ready(contextFor("", () => Response.json({})).context)).toBe(false);
    expect(provider.ready(contextFor("not an address", () => Response.json({})).context)).toBe(false);
    const { context, fetch } = contextFor("search.example.org/searx/", () => Response.json({ results: [{ title: "A", url: "https://example.com", content: "s" }], answers: [], suggestions: [] }));
    expect(provider.ready(context)).toBe(true);
    expect((await provider.search({ query: "a&b", time: "year" }, context)).results).toEqual([{ title: "A", url: "https://example.com/", snippet: "s" }]);
    expect(fetch.mock.calls[0][0]).toBe("https://search.example.org/searx/search?q=a%26b&format=json&time_range=year");
  });

  it("says what to change when the server doesn't answer as it should", async () => {
    const ask = (answer: () => Response) => provider.search({ query: "x" }, contextFor("http://box:8080", answer).context);
    await expect(ask(() => new Response("Forbidden", { status: 403 }))).rejects.toThrow(/add json to search\.formats/);
    await expect(ask(() => new Response("<html>"))).rejects.toThrow(/didn't answer as SearXNG/);
    await expect(ask(() => Response.json({ results: [], unresponsive_engines: [["duckduckgo", "CAPTCHA"]] }))).rejects.toThrow(/search sites didn't answer/);
    expect((await ask(() => Response.json({ results: [], unresponsive_engines: [] }))).results).toEqual([]);
  });

  describe("with a server of its own on this computer", () => {
    const found = { results: [{ title: "A", url: "https://example.com" }], answers: [], suggestions: [] };
    const contextWith = (settings: Record<string, unknown>, server: () => Promise<string>, answer: (url: string) => Response = () => Response.json(found)) => {
      const fetch = vi.fn<SearchContext["fetch"]>(async (url) => answer(url));
      return { context: { setting: (key: string) => settings[key], secret: async () => null, fetch, server } satisfies SearchContext, fetch };
    };
    const up = async () => "http://127.0.0.1:5000";

    it("asks that one, as safe as the person set it", async () => {
      const { context, fetch } = contextWith({ address: "https://search.example.org" }, up);
      expect(provider.ready(context)).toBe(true);
      expect(await provider.search({ query: "x" }, context)).toMatchObject({ results: [{ title: "A" }], from: "this computer" });
      expect(fetch).toHaveBeenCalledOnce();
      expect(fetch.mock.calls[0]).toEqual(["http://127.0.0.1:5000/search?q=x&format=json&safesearch=1", { headers: { Accept: "application/json", "X-Real-IP": "127.0.0.1" }, signal: undefined }]);
      for (const [safe, sent] of [[0, "0"], [2, "2"], ["2", "1"]]) {
        const { context: set, fetch: asked } = contextWith({ safe }, up);
        await provider.search({ query: "x" }, set);
        expect(new URL(asked.mock.calls[0][0]).searchParams.get("safesearch")).toBe(sent);
      }
    });

    it("goes on to the person's other server when it can't", async () => {
      const down = async () => Promise.reject(new Error("This needs Podman or Docker."));
      const { context, fetch } = contextWith({ address: "https://search.example.org" }, down);
      expect(await provider.search({ query: "x" }, context)).not.toHaveProperty("from");
      expect(fetch.mock.calls[0]).toEqual(["https://search.example.org/search?q=x&format=json", { headers: { Accept: "application/json" }, signal: undefined }]);
      await expect(provider.search({ query: "x" }, contextWith({}, down).context)).rejects.toThrow("needs Podman or Docker");
      const stop = new AbortController();
      stop.abort();
      fetch.mockClear();
      await expect(provider.search({ query: "x" }, context, stop.signal)).rejects.toThrow();
      expect(fetch).not.toHaveBeenCalled();
    });
  });

  it("takes addresses as people type them", () => {
    expect(["192.168.1.5:8080", "localhost:8888", "[::1]:80", "nas", "nas.local/search", "search.example.org", "http://search.example.org", " https://a.b ", "javascript:alert(1)", "a b"].map(typedAddress)).toEqual([
      "http://192.168.1.5:8080/", "http://localhost:8888/", "http://[::1]/", "http://nas/", "http://nas.local/search", "https://search.example.org/", "http://search.example.org/", "https://a.b/", "", "",
    ]);
  });
});
