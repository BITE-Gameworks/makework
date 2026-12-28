import { afterEach, describe, expect, it, vi } from "vitest";

const node = {
  onlineNodes: () => new Map([[7, "peer7"], [8, "peer8"]]),
  nodeName: (user: number) => `node#${user}`,
  aiModels: vi.fn(async (peer: string) => ({ models: [{ id: "claude", busy: peer === "peer7" ? 3 : 0 }] })),
  aiRun: vi.fn(async (peer: string, _request: { id?: string }) => ({ ok: true, reply: { text: `from ${peer}`, promptTokens: 1, completionTokens: 1, tokensPerSecond: null, ms: 1 } })),
  aiStop: vi.fn(async () => true),
};
vi.mock("../../../src/p2p/nodes", () => ({ nodeLinkOf: (id: string) => (id === "w" ? node : undefined) }));
const here = vi.hoisted(() => ({ aiNode: null as { url: string; name: string; token: string } | null }));
vi.mock("../../../src/core/ai/aiNode", async (original) => ({ ...await original<object>(), localAiNode: async () => here.aiNode }));
import { aiAnswerer, aiChatModels, aiComplete, aiJson, aiLoading, aiModelReach, aiModelNames, aiModelOptions, aiNodeSearchesHere, aiPageSources, aiSearchSources, removeOwnSource, saveOwnSource, setAiChoice, setAiEnabled, setOwnRole } from "../../../src/core/ai";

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

  it("tells which source answers, and whether a workspace uses the one that has a model", async () => {
    serve();
    setAiEnabled(true);
    saveOwnSource({ id: "b", label: "My node", kind: "openai", url: "http://b" });
    expect(await aiAnswerer({ model: "big" })).toEqual({ model: "big", source: "My node", shared: false });
    expect(await aiAnswerer({ model: "claude", workspaceId: "w" })).toMatchObject({ model: "claude", shared: true });
    expect([await aiModelReach("big", "w"), await aiModelReach("claude", "w"), await aiModelReach("gone", "w")]).toEqual(["offered", "offered", "none"]);
    setAiChoice("w", "workspace");
    expect([await aiModelReach("big", "w"), await aiModelReach("claude", "w"), await aiModelReach("gone", "w")]).toEqual(["own", "offered", "none"]);
    setAiChoice("w", "both");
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
