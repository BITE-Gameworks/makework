import { afterEach, describe, expect, it, vi } from "vitest";

const node = {
  onlineNodes: () => new Map([[7, "peer7"], [8, "peer8"]]),
  nodeName: (user: number) => `node#${user}`,
  aiModels: vi.fn(async (peer: string) => ({ models: [{ id: "claude", busy: peer === "peer7" ? 3 : 0 }] })),
  aiRun: vi.fn(async (peer: string, _request: { id?: string }) => ({ ok: true, reply: { text: `from ${peer}`, promptTokens: 1, completionTokens: 1, tokensPerSecond: null, ms: 1 } })),
  aiStop: vi.fn(async () => true),
};
vi.mock("../../../src/p2p/nodes", () => ({ nodeLinkOf: (id: string) => (id === "w" ? node : undefined) }));
const here = vi.hoisted(() => ({ aiNode: null as { url: string; name: string; token: string } | null, workspaceServers: [] as string[] }));
vi.mock("../../../src/core/workspaces", async (original) => ({ ...await original<object>(), workspaceApi: () => ({ plugin: () => ({
  read: async () => [{ key: "ai.sources", value: JSON.stringify(here.workspaceServers.map((url, id) => ({ id: String(id), label: "", url }))) }],
}) }) }));
vi.mock("../../../src/core/ai/aiNode", async (original) => ({ ...await original<object>(), localAiNode: async () => here.aiNode }));
import { aiAnswerer, aiChatModels, aiComplete, aiJson, aiLoading, aiModelNames, aiModelOptions, aiNodeSearchesHere, aiPageSources, aiReadAhead, aiSearchSources, removeOwnSource, saveOwnSource, setAiChoice, setAiEnabled, setOwnRole } from "../../../src/core/ai";
import { holdSourceKey } from "../../../src/core/ai/settings";

const servers: Record<string, string[]> = { "http://a": ["small"], "http://b": ["big"], "http://local-node": ["an-embedding", "chat"] };
const asked: { url: string; model: unknown }[] = [];

function serve() {
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: { body?: string }) => {
    const base = Object.keys(servers).find((b) => url.startsWith(b));
    if (!base) throw new TypeError("fetch failed");
    if (url.endsWith("/v1/models")) return { ok: true, json: async () => ({ data: servers[base].map((id) => ({ id })) }) };
    if (url.includes("/props")) return { ok: true, json: async () => ({ total_slots: 1 }) };
    asked.push({ url: base, model: JSON.parse(init!.body!).model });
    return { ok: true, json: async () => ({ choices: [{ message: { content: "hi" } }], usage: {} }) };
  }));
}

describe("core/ai", () => {
  afterEach(async () => {
    await removeOwnSource("a");
    await removeOwnSource("b");
    await removeOwnSource("gone");
    await removeOwnSource("ainode");
    setOwnRole("smart", "");
    setOwnRole("fast", "");
    setAiEnabled(false);
    asked.length = 0;
  });

  it("refuses while AI features are off", async () => {
    await expect(aiComplete({}, [{ role: "user", content: "x" }])).rejects.toThrow(/off on this device/);
  });

  it("sends a picked model to the source that offers it, and a role to its model", async () => {
    serve();
    setAiEnabled(true);
    saveOwnSource({ id: "a", label: "A", kind: "openai", url: "http://a" });
    saveOwnSource({ id: "b", label: "B", kind: "openai", url: "http://b" });
    expect((await aiModelNames()).toSorted()).toEqual(["big", "small"]);
    await aiComplete({ model: "big" }, [{ role: "user", content: "x" }]);
    setOwnRole("fast", "small");
    await aiComplete({ role: "fast" }, [{ role: "user", content: "x" }]);
    expect(asked).toEqual([{ url: "http://b", model: "big" }, { url: "http://a", model: "small" }]);
  });

  it("lists chat models for a picker, with the one the role uses", async () => {
    serve();
    setAiEnabled(true);
    saveOwnSource({ id: "a", label: "A", kind: "openai", url: "http://a" });
    saveOwnSource({ id: "b", label: "B", kind: "openai", url: "http://b" });
    setOwnRole("smart", "big");
    expect(await aiChatModels("fast")).toEqual({ models: ["big", "small"], usual: "big", sources: { big: "B", small: "A" } });
  });

  it("tells which source answers", async () => {
    serve();
    setAiEnabled(true);
    saveOwnSource({ id: "b", label: "My node", kind: "openai", url: "http://b" });
    expect(await aiAnswerer({ model: "big" })).toEqual({ model: "big", source: "My node", shared: false });
    expect(await aiAnswerer({ model: "claude", workspaceId: "w" })).toMatchObject({ model: "claude", shared: true });
  });

  it("asks this device's AI Node whether a model is being loaded", async () => {
    serve();
    setAiEnabled(true);
    saveOwnSource({ id: "a", label: "A", kind: "openai", url: "http://a" });
    saveOwnSource({ id: "ainode", label: "Node", kind: "openai", url: "http://local-node", aiNode: true });
    const others = fetch;
    let state = "loading";
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) =>
      (url === "http://local-node/api/status" ? { ok: true, status: 200, json: async () => ({ models: [{ id: "chat", state }] }) } : others(url, init))));
    expect(await aiLoading({ model: "chat" })).toBe(true);
    state = "ready";
    expect(await aiLoading({ model: "chat" })).toBe(false);
    expect(await aiLoading({ model: "small" })).toBeNull();
  });

  describe("reading ahead", () => {
    const docs = [{ role: "user" as const, content: "docs" }];
    const sent: { url: string; tokens: unknown }[] = [];
    // `settings`: what llama.cpp says about a model it runs. `loaded`: what Ollama has in memory.
    function serving(status: object = {}, settings?: object, loaded?: string[]) {
      sent.length = 0;
      setAiEnabled(true);
      vi.stubGlobal("fetch", vi.fn(async (url: string, init?: { body?: string }) => {
        if (url.endsWith("/api/status")) return Response.json(status);
        if (url.endsWith("/api/ps")) return loaded ? Response.json({ models: loaded.map((name) => ({ name })) }) : new Response("", { status: 404 });
        if (url.endsWith("/v1/models")) return Response.json({ data: [{ id: "m" }, { id: "m:7b" }, { id: "m:cloud" }, { id: "ollama/m:7b-cloud" }] });
        if (url.includes("/props")) return settings ? Response.json(settings) : Response.json({}, { status: 404 });
        sent.push({ url, tokens: JSON.parse(init!.body!).max_tokens });
        return Response.json({ choices: [{ message: { content: "" }, finish_reason: "length" }], usage: { prompt_tokens: 9 } });
      }));
    }
    const aiNode = (id: string) => saveOwnSource({ id: "ainode", label: "", kind: "openai", url: `http://${id}`, aiNode: true });
    const server = (url: string) => saveOwnSource({ id: "a", label: "", kind: "openai", url });

    it("asks the own AI Node for one token, and says how long it keeps the model", async () => {
      serving({ idleMinutes: 15, models: [{ id: "m", state: "stopped" }] });
      aiNode("ahead-1");
      const onStart = vi.fn();
      expect(await aiReadAhead({ model: "m" }, docs, { ifLoaded: true, onStart })).toBeNull();
      expect([sent.length, onStart.mock.calls.length]).toEqual([0, 0]);
      expect(await aiReadAhead({ model: "m" }, docs, { onStart })).toMatchObject({ keptMs: 15 * 60_000, reply: { promptTokens: 9 } });
      expect(sent).toEqual([{ url: "http://ahead-1/v1/chat/completions", tokens: 1 }]);
      expect(onStart).toHaveBeenCalledTimes(1);
      serving({ idleMinutes: 0, models: [{ id: "m", state: "ready" }] });
      expect(await aiReadAhead({ model: "m" }, docs, { ifLoaded: true })).toMatchObject({ keptMs: null });
      // A model of a server beside it, of which it doesn't know whether it is loaded.
      serving({ idleMinutes: 60, models: [] });
      expect(await aiReadAhead({ model: "m" }, docs)).toMatchObject({ keptMs: null });
      expect(await aiReadAhead({ model: "m" }, docs, { ifLoaded: true })).toBeNull();
    });

    it("asks a server that llama.cpp runs on, and others only nearby and without a key", async () => {
      serving({}, { total_slots: 1, default_generation_settings: { n_ctx: 8000 } });
      server("https://llama.example.com");
      expect(await aiReadAhead({ model: "m" }, docs)).toMatchObject({ keptMs: null });
      serving();
      server("http://studio-box:1234");
      expect(await aiReadAhead({ model: "m" }, docs)).toMatchObject({ keptMs: null });
      expect(await aiReadAhead({ model: "m" }, docs, { ifLoaded: true })).toBeNull();
      expect(sent).toHaveLength(1);
      sent.length = 0;
      server("https://paid.example.com");
      expect(await aiReadAhead({ model: "m" }, docs)).toBeNull();
      holdSourceKey("a", "key");
      server("http://proxy-box:4000");
      expect(await aiReadAhead({ model: "m" }, docs)).toBeNull();
      expect(sent).toEqual([]);
    });

    it("keeps a model loaded in Ollama, but doesn't load it again, and leaves out what Ollama's paid service runs", async () => {
      serving({}, undefined, ["m:7b", "m:latest"]);
      server("http://ollama-box:11434");
      expect(await aiReadAhead({ model: "m:7b" }, docs, { ifLoaded: true })).toMatchObject({ keptMs: 5 * 60_000 });
      expect(await aiReadAhead({ model: "m" }, docs, { ifLoaded: true })).toMatchObject({ keptMs: 5 * 60_000 });
      serving({}, undefined, ["another"]);
      expect(await aiReadAhead({ model: "m:7b" }, docs, { ifLoaded: true })).toBeNull();
      expect(sent).toEqual([]);
      expect(await aiReadAhead({ model: "m:7b" }, docs)).toMatchObject({ keptMs: 5 * 60_000 });
      sent.length = 0;
      expect(await aiReadAhead({ model: "m:cloud" }, docs)).toBeNull();
      serving({ idleMinutes: 15, models: [] });
      aiNode("ahead-cloud");
      expect(await aiReadAhead({ model: "ollama/m:7b-cloud" }, docs)).toBeNull();
      expect(sent).toEqual([]);
    });

    it("leaves out a workspace's server, unless llama.cpp runs it", async () => {
      const target = { workspaceId: "w", model: "m" };
      here.workspaceServers = ["http://192.168.0.7:11434"];
      serving({}, undefined, ["m:latest"]);
      expect(await aiReadAhead(target, docs)).toBeNull();
      expect(sent).toEqual([]);
      here.workspaceServers = ["http://192.168.0.8:8080"];
      serving({}, { total_slots: 1, default_generation_settings: { n_ctx: 8000 } });
      expect(await aiReadAhead(target, docs)).toMatchObject({ keptMs: null });
      here.workspaceServers = [];
    });

    it("stops the model's request when it is stopped", async () => {
      serving({ idleMinutes: 15, models: [{ id: "m", state: "ready" }] });
      aiNode("ahead-2");
      const answer = vi.mocked(fetch).getMockImplementation()!, stopped = vi.fn();
      vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => (url.endsWith("/v1/chat/completions")
        ? new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(stopped()))) : answer(url, init))));
      const stop = new AbortController();
      await expect(aiReadAhead({ model: "m" }, docs, { signal: stop.signal, onStart: () => setTimeout(() => stop.abort(), 20) })).rejects.toThrow();
      expect(stopped).toHaveBeenCalledTimes(1);
    });

    it("asks a node once an answer of it said what its model held", async () => {
      serving();
      const target = { workspaceId: "w", model: "claude" };
      node.aiRun.mockClear();
      await aiComplete(target, docs);
      expect(await aiReadAhead(target, docs)).toBeNull();
      expect(node.aiRun).toHaveBeenCalledTimes(1);
      node.aiRun.mockResolvedValueOnce({ ok: true, reply: { text: "", promptTokens: 9, heldTokens: 0, completionTokens: 1, tokensPerSecond: null, ms: 1 } } as Awaited<ReturnType<typeof node.aiRun>>);
      await aiComplete(target, docs);
      expect(await aiReadAhead(target, docs, { ifLoaded: true })).toBeNull();
      expect(await aiReadAhead(target, docs)).toMatchObject({ keptMs: null });
      expect(node.aiRun).toHaveBeenLastCalledWith("peer8", expect.objectContaining({ kind: "chat", maxTokens: 1 }));
      // That answer came from another source of the node.
      expect(await aiReadAhead(target, docs)).toBeNull();
    });
  });

  it("sends text cut inside an emoji so that a server can read it", async () => {
    serve();
    setAiEnabled(true);
    saveOwnSource({ id: "a", label: "A", kind: "openai", url: "http://a" });
    const picture = { type: "image_url" as const, image_url: { url: "data:image/png;base64,AA==" } };
    await aiComplete({}, [
      { role: "system", content: "Whole 😀" },
      { role: "user", content: [{ type: "text", text: "half 😀".slice(0, -1) }, picture] },
    ]);
    const { messages } = JSON.parse(String(vi.mocked(fetch).mock.lastCall![1]!.body));
    expect(messages).toEqual([{ role: "system", content: "Whole 😀" }, { role: "user", content: [{ type: "text", text: "half \uFFFD" }, picture] }]);
  });

  it("says in plain words that a node's answer isn't in the form asked for", async () => {
    setAiEnabled(true);
    await expect(aiJson({ workspaceId: "w", model: "claude" }, [{ role: "user", content: "x" }], { type: "object" })).rejects.toThrow(/answer wasn't usable/);
  });

  it("falls back to the role's model when the picked one is gone", async () => {
    serve();
    setAiEnabled(true);
    saveOwnSource({ id: "a", label: "A", kind: "openai", url: "http://a" });
    setOwnRole("smart", "small");
    await aiComplete({ model: "gone", role: "smart" }, [{ role: "user", content: "x" }]);
    expect(asked).toEqual([{ url: "http://a", model: "small" }]);
    setOwnRole("smart", "");
    await expect(aiComplete({ model: "gone" }, [{ role: "user", content: "x" }])).rejects.toThrow(/No AI source offers gone/);
  });

  it("with nothing picked, takes the first source that answers and a model that isn't for embeddings", async () => {
    serve();
    setAiEnabled(true);
    saveOwnSource({ id: "gone", label: "", kind: "openai", url: "http://nothing-here" });
    saveOwnSource({ id: "ainode", label: "", kind: "openai", url: "http://local-node", aiNode: true });
    await aiComplete({}, [{ role: "user", content: "x" }]);
    expect(asked).toEqual([{ url: "http://local-node", model: "chat" }]);
  });

  it("asks the least busy node that offers the model, and only uses own sources when told to", async () => {
    setAiEnabled(true);
    expect(await aiModelOptions("w")).toEqual([{ value: "claude", detail: "node#7, node#8" }]);
    expect((await aiComplete({ workspaceId: "w", model: "claude" }, [{ role: "user", content: "x" }])).text).toBe("from peer8");
    setAiChoice("w", "own");
    await expect(aiComplete({ workspaceId: "w", model: "claude" }, [{ role: "user", content: "x" }])).rejects.toThrow(/No AI is set up/);
    setAiChoice("w", "both");
  });

  it("opens web pages with its own AI Node first, then with nodes that offer it", async () => {
    const pages: { headers: Record<string, string>; body: unknown }[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: { body?: string; headers: Record<string, string> }) => {
      if (url === "http://ainode/v1/search/status") return Response.json({ offered: true, pages: true });
      if (url !== "http://ainode/v1/page") throw new TypeError("fetch failed");
      pages.push({ headers: init!.headers, body: JSON.parse(init!.body!) });
      return Response.json({ id: "mine", other: 1 });
    }));
    node.aiModels.mockImplementation(async (peer: string) => ({ models: [], ...(peer === "peer8" ? { pages: true } : { search: true }) }) as never);
    node.aiRun.mockImplementation(async (_peer, request) => ((request as { ask?: { do: string } }).ask?.do === "open" ? { ok: true, shown: { id: "theirs" } } : { ok: false, error: "Try again later." }) as never);
    setAiEnabled(true);
    saveOwnSource({ id: "ainode", label: "Box", kind: "openai", url: "http://ainode", aiNode: true });
    const [mine, theirs, ...rest] = await aiPageSources("w");
    expect([mine.name, theirs.name, rest.length]).toEqual(["Box", "node#8", 0]);
    expect((await aiSearchSources("w")).map((s) => s.name)).toEqual(["Box", "node#7"]);
    const size = { width: 800, height: 600, scale: 1, touch: false };
    expect(await mine.ask({ do: "open", size })).toEqual({ id: "mine" });
    expect(pages[0].body).toEqual({ ask: { do: "open", size } });
    expect(await theirs.ask({ do: "open", size })).toEqual({ id: "theirs" });
    expect(node.aiRun).toHaveBeenLastCalledWith("peer8", { id: expect.any(String), kind: "page", ask: { do: "open", size } });
    await expect(theirs.ask({ do: "copy", id: "theirs" })).rejects.toMatchObject({ name: "ShownError", message: "node#8: Try again later." });
    node.aiModels.mockReset();
    node.aiRun.mockReset();
  });

  it("tells whether this computer's AI Node searches, as it is now", async () => {
    let offered = false;
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ offered }) })));
    setAiEnabled(true);
    here.aiNode = { url: "http://127.0.0.1:41434", name: "Box", token: "t" };
    saveOwnSource({ id: "ainode", label: "Box", kind: "openai", url: "http://localhost:41434", aiNode: true });
    expect(await aiNodeSearchesHere()).toBe(false);
    offered = true;
    expect(await aiNodeSearchesHere()).toBe(true);
    expect((await aiSearchSources()).map((s) => s.name)).toEqual(["Box"]);
    // One this app doesn't use.
    here.aiNode = { ...here.aiNode, url: "http://127.0.0.1:50000" };
    expect(await aiNodeSearchesHere()).toBe(false);
    here.aiNode = null;
  });

  it("stops the request on the node when the asker stops it", async () => {
    setAiEnabled(true);
    node.aiRun.mockImplementationOnce(() => new Promise(() => {}));
    const stop = new AbortController();
    const asking = aiComplete({ workspaceId: "w", model: "claude" }, [{ role: "user", content: "x" }], { signal: stop.signal });
    await vi.waitFor(() => expect(node.aiRun).toHaveBeenLastCalledWith("peer8", expect.objectContaining({ id: expect.any(String) })));
    stop.abort();
    await expect(asking).rejects.toThrow();
    expect(node.aiStop).toHaveBeenCalledWith("peer8", node.aiRun.mock.lastCall![1].id);
  });
});
