import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AiRunRequest } from "../../src/p2p/nodeAi";
import type { ClientPlugin } from "../../src/plugins/types";

const asked: string[] = [];
const result = (from: string) => ({ results: [{ title: from, url: `https://example.com/${from}`, snippet: "" }], answers: [], suggestions: [] });
const node = {
  onlineNodes: () => new Map([[7, "peer7"]]),
  nodeName: () => "Home",
  aiModels: vi.fn(async () => ({ models: [], search: true })),
  aiRun: vi.fn(async (_peer: string, request: AiRunRequest) => {
    asked.push(`node ${request.kind}`);
    return request.kind === "read" ? { ok: true, page: { url: request.url, text: "from node", truncated: false } } : { ok: true, found: result("node") };
  }),
  aiStop: vi.fn(async () => true),
};
vi.mock("../../src/p2p/nodes", async (original) => ({ ...await original<object>(), nodeLinkOf: (id: string) => (id === "w" ? node : undefined) }));
const relay = vi.hoisted(() => ({
  web: { search: vi.fn(), read: vi.fn() },
  mcp: { fetch: vi.fn(), stopFetch: vi.fn() },
  searchServer: undefined as object | undefined,
  aiNode: undefined as object | undefined,
}));
vi.mock("../../src/core/desktop", async (original) => ({ ...await original<object>(), desktop: relay }));

import { removeOwnSource, saveOwnSource, setAiChoice, setAiEnabled, setAiKindOn } from "../../src/core/ai";
import { channelSearch, webRead, webSearch } from "../../src/core/webSearch";
import type { SearchHostStatus } from "../../src/core/desktop";
import { registerBuiltIn, setEnabled } from "../../src/plugins/registry";
import { setPluginSetting } from "../../src/plugins/settings";
import type { SearchServerState } from "../../src/plugins/types";

const engine: ClientPlugin = {
  manifest: { id: "test.engine", name: "Engine", version: "1" },
  settings: [{ key: "address", label: "Address", type: "text" }, { key: "note", label: "Note", type: "toggle" }],
  search: {
    ready: (context) => !!context.setting("address"),
    async search(query, context, signal) {
      asked.push("plugin search");
      const response = await context.fetch(`${String(context.setting("address"))}/find?q=${query.query}`, { signal });
      return response.json();
    },
  },
};
registerBuiltIn(engine);

let aiNodeSearches = true;
beforeEach(() => {
  asked.length = 0;
  aiNodeSearches = true;
  setEnabled("test.engine", true);
  setAiEnabled(true);
  saveOwnSource({ id: "box", label: "Box", kind: "openai", url: `http://localhost:${4000 + Math.floor(Math.random() * 9000)}`, aiNode: true });
  relay.web.search.mockImplementation(async () => (asked.push("desktop search"), result("desktop").results));
  relay.web.read.mockImplementation(async (url: string) => (asked.push("desktop read"), { url, text: "from desktop", truncated: false }));
  relay.mcp.fetch.mockImplementation(async (_id: string, address: string) => (asked.push(address), { status: 200, type: "application/json", session: "", body: JSON.stringify(result("plugin")) }));
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url.endsWith("/v1/search/status")) return Response.json({ offered: true });
    asked.push(url.includes("/v1/read") ? "own read" : "own search");
    if (!aiNodeSearches) return Response.json({ error: { message: "Too many searches." } }, { status: 429 });
    return Response.json(url.includes("/v1/read") ? { url: "https://example.com/", text: "from own", truncated: false } : result("own"));
  }));
});
afterEach(async () => {
  await removeOwnSource("box");
  setPluginSetting("test.engine", "address", "");
  setAiChoice("w", "both");
  setAiKindOn("text", true);
  setAiEnabled(false);
  vi.unstubAllGlobals();
});

describe("web search", () => {
  it("asks a search plugin first, once its address is set", async () => {
    expect((await webSearch({ query: "x" }, "w")).from).toBe("Box");
    setPluginSetting("test.engine", "address", "http://192.168.1.5:8080");
    expect(await webSearch({ query: "x" }, "w")).toEqual({ ...result("plugin"), from: "Engine" });
    expect(asked).toEqual(["own search", "plugin search", "http://192.168.1.5:8080/find?q=x"]);
    setEnabled("test.engine", false);
    expect((await webSearch({ query: "x" }, "w")).from).toBe("Box");
  });

  it("goes on to the next way when one fails: this device's AI Node, a node, the desktop app", async () => {
    relay.mcp.fetch.mockRejectedValue(new Error("refused"));
    setPluginSetting("test.engine", "address", "http://192.168.1.5:8080");
    aiNodeSearches = false;
    expect((await webSearch({ query: "x" }, "w")).from).toBe("Home");
    expect(asked).toEqual(["plugin search", "own search", "node search"]);
    node.aiRun.mockResolvedValueOnce({ ok: false, error: "no" } as never);
    expect((await webSearch({ query: "x" }, "w")).from).toBe("this app");
    expect(asked.at(-1)).toBe("desktop search");
  });

  it("reads pages with the first way that can", async () => {
    setPluginSetting("test.engine", "address", "http://192.168.1.5:8080");
    expect((await webRead("https://example.com", "w")).text).toBe("from own");
    aiNodeSearches = false;
    expect((await webRead("https://example.com", "w")).text).toBe("from node");
    expect(asked).toEqual(["own read", "own read", "node read"]);
  });

  it("reads more of a page for what looks for a part of it, in this app before an AI Node, which gives less", async () => {
    relay.web.read.mockImplementation(async (url: string, long?: boolean) => ({ url, text: "x".repeat(long ? 90_000 : 6000), truncated: true }));
    const read = async (long: boolean) => (await webRead("https://example.com", "w", undefined, long)).text;
    expect(await read(false)).toBe("from own");
    expect(await read(true)).toHaveLength(60_000);
    relay.web.read.mockRejectedValue(new Error("The site answered 500."));
    expect(await read(true)).toBe("from own");
  });

  it("keeps to whose AI the person chose, and to none with AI features off", async () => {
    setAiChoice("w", "workspace");
    expect((await webSearch({ query: "x" }, "w")).from).toBe("Home");
    setAiKindOn("text", false);
    expect((await webSearch({ query: "x" }, "w")).from).toBe("Home");
    setAiEnabled(false);
    expect((await webSearch({ query: "x" }, "w")).from).toBe("this app");
  });

  it("gives the last reason when nothing works, and stops when told to", async () => {
    aiNodeSearches = false;
    relay.web.search.mockRejectedValue(new Error("Error invoking remote method 'web:search': Error: The site answered 500."));
    await expect(webSearch({ query: "x" })).rejects.toThrow(/^The site answered 500\.$/);
    const stop = new AbortController();
    stop.abort(new Error("Stopped"));
    asked.length = 0;
    await expect(webSearch({ query: "x" }, "w", stop.signal)).rejects.toThrow("Stopped");
    expect(asked).toEqual([]);
  });

  it("searches in a search plugin's own view with that plugin and AI Nodes, and nothing else", async () => {
    const { find, read } = channelSearch("w", "test.engine");
    setPluginSetting("test.engine", "address", "http://192.168.1.5:8080");
    expect((await find({ query: "x" })).from).toBe("Engine");
    relay.mcp.fetch.mockRejectedValue(new Error("refused"));
    expect((await find({ query: "x" })).from).toBe("Box");
    aiNodeSearches = false;
    node.aiRun.mockResolvedValueOnce({ ok: false, error: "The search sites didn't answer." } as never);
    await expect(find({ query: "x" })).rejects.toThrow("The search sites didn't answer.");
    setPluginSetting("test.engine", "address", "");
    setAiEnabled(false);
    await expect(find({ query: "x" })).rejects.toThrow(/Web search on an AI Node .*, or set the server Engine asks/);
    expect(asked).not.toContain("desktop search");
    expect((await read("https://example.com")).text).toBe("from desktop");
    expect((await channelSearch("w", "test.other").find({ query: "x" })).from).toBe("this app");
  });

  it("lets a plugin reach only the servers its settings name", async () => {
    setPluginSetting("test.engine", "address", "https://search.example");
    const reach = vi.spyOn(engine.search!, "search").mockImplementation(async (_query, context) => (await context.fetch("http://192.168.1.1/admin")).json());
    expect((await webSearch({ query: "x" }, "w")).from).toBe("Box");
    expect(relay.mcp.fetch).not.toHaveBeenCalledWith(expect.anything(), "http://192.168.1.1/admin", expect.anything());
    reach.mockRestore();
  });
});

describe("a search plugin's own server on this computer", () => {
  const own: ClientPlugin = {
    manifest: { id: "test.own", name: "Own", version: "1" },
    search: {
      ready: (context) => !!context.server,
      search: async (_query, context) => ({ ...await (await context.fetch(`${await context.server!()}/find`)).json(), from: "this computer" }),
    },
  };
  registerBuiltIn(own);
  let status: SearchHostStatus;
  let tell: (status: SearchHostStatus) => void = () => {};
  const bridge = {
    status: async () => status,
    onStatus: (handler: typeof tell) => {
      tell = handler;
      return () => void (tell = () => {});
    },
    address: vi.fn(async (_plugin: string) => "http://127.0.0.1:5000"),
    setOn: vi.fn(async () => status),
  };
  beforeEach(() => {
    status = { on: ["test.own"], kept: ["test.own"], state: "resting", address: null, version: null, progress: null, error: null, problem: null, get: [], command: null };
    relay.searchServer = bridge;
  });
  afterEach(() => {
    relay.searchServer = undefined;
    relay.aiNode = undefined;
    bridge.address.mockClear();
  });

  it("is started for a search once the person turned it on, without AI features too", async () => {
    setAiEnabled(false);
    expect(await webSearch({ query: "x" }, "w")).toEqual({ ...result("plugin"), from: "this computer" });
    expect(asked).toEqual(["http://127.0.0.1:5000/find"]);
    expect(bridge.address).toHaveBeenCalledWith("test.own");
    status.on = ["test.other"];
    expect((await webSearch({ query: "x" }, "w")).from).toBe("this app");
  });

  it("gives way to the next while it can't answer, with its own reason when there is none", async () => {
    for (const state of ["getting", "failed"] as const) {
      status.state = state;
      expect((await webSearch({ query: "x" }, "w")).from).toBe("Box");
    }
    status.state = "starting";
    status.kept = [];
    expect((await webSearch({ query: "x" }, "w")).from).toBe("Box");
    expect(bridge.address).not.toHaveBeenCalled();
    status.kept = ["test.own"];
    bridge.address.mockRejectedValue(new Error("Error invoking remote method 'search-server:address': Error: This needs Podman or Docker."));
    expect((await webSearch({ query: "x" }, "w")).from).toBe("Box");
    setAiEnabled(false);
    await expect(channelSearch("w", "test.own").find({ query: "x" })).rejects.toThrow(/^This needs Podman or Docker\.$/);
    bridge.address.mockResolvedValue("http://127.0.0.1:5000");
  });

  it("is the only address on this computer the plugin reaches", async () => {
    const reach = vi.spyOn(own.search!, "search").mockImplementation(async (_query, context) => {
      await context.server!();
      return (await context.fetch("http://127.0.0.1:41434/api/status")).json();
    });
    expect((await webSearch({ query: "x" }, "w")).from).toBe("Box");
    expect(relay.mcp.fetch).not.toHaveBeenCalledWith(expect.anything(), "http://127.0.0.1:41434/api/status", expect.anything());
    reach.mockRestore();
  });

  it("tells the channel whether anything can search, and what to do when nothing can", async () => {
    const { ready, find } = channelSearch("w", "test.own");
    expect(await ready!()).toBe(true);
    status.state = "failed";
    expect(await ready!()).toBe(true);
    setAiEnabled(false);
    expect(await ready!()).toBe(false);
    await expect(find({ query: "x" })).rejects.toThrow(/Web search on an AI Node .*, or run Own on this computer/);
    status.state = "resting";
    expect(await ready!()).toBe(true);
    status.on = [];
    expect(await ready!()).toBe(false);
  });

  it("shows the plugin its own state, and whether this computer's AI Node searches already", async () => {
    const { server } = channelSearch("w", "test.own");
    const seen: SearchServerState[] = [];
    const stop = server!.watch((state) => seen.push(state));
    await vi.waitFor(() => expect(seen[0]).toMatchObject({ on: true, kept: true, state: "resting", aiNode: false }));
    tell({ ...status, on: [], state: "failed", problem: "This needs Podman or Docker.", get: [{ name: "Podman", url: "https://podman.io" }] });
    expect(seen.at(-1)).toMatchObject({ on: false, state: "failed", error: "This needs Podman or Docker.", get: [{ name: "Podman" }] });
    stop();
    const before = seen.length;
    tell(status);
    expect(seen).toHaveLength(before);

    relay.aiNode = { local: async () => ({ url: "http://127.0.0.1:41999", token: "t", name: "Here" }) };
    saveOwnSource({ id: "box", label: "Box", kind: "openai", url: "http://localhost:41999", aiNode: true });
    server!.watch((state) => seen.push(state));
    await vi.waitFor(() => expect(seen.at(-1)).toMatchObject({ aiNode: true }));
    expect(channelSearch("w", "test.nothing").server).toBeUndefined();
    relay.searchServer = undefined;
    expect(channelSearch("w", "test.own").server).toBeUndefined();
  });
});
