import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tokenHash, type AiNodeConfig } from "../../src/ainode/config";
import { createBody, Docker, DockerError } from "../../src/ainode/docker";
import type { FoundEngine } from "../../src/ainode/engine";
import type { Launched } from "../../src/ainode/runtime";
import { Sear, searPlan, searSettings } from "../../src/ainode/sear";
import { startAiServer } from "../../src/ainode/server";
import type { AiNodeService } from "../../src/ainode/service";

const engine = { socket: "/none", api: "/v1.41", engine: "docker" as const, version: "1" };
const listen = (server: Server) => new Promise<number>((resolve) => server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)));

const servers: Server[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  servers.splice(0).forEach((s) => s.close());
});

// SearXNG as its container answers, and a Docker that "runs" it.
async function setUp({ image = "one" as string | null, found = {} as Partial<FoundEngine> } = {}) {
  const asked: URL[] = [];
  const searxng = createServer((request, response) => {
    const url = new URL(request.url!, "http://searxng");
    if (url.pathname === "/healthz") return void response.end("OK");
    asked.push(url);
    response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
      results: [
        { title: "  A  page ", url: "https://example.com/a", content: "About <b>it</b>", publishedDate: "2026-12-01T00:00:00", img_src: "" },
        { title: "Again", url: "https://example.com/a", content: "" },
        { title: "Bad", url: "javascript:alert(1)", content: "" },
      ],
      answers: [{ answer: "42" }, "plain"], suggestions: ["more"],
    }));
  });
  servers.push(searxng);
  const port = await listen(searxng);
  const engineState = { image, next: image ?? "one", running: 0, removed: [] as string[], exits: [] as ((code: number | null) => void)[] };
  vi.spyOn(Docker.prototype, "image").mockImplementation(async () => (engineState.image ? { id: engineState.image, labels: { "org.opencontainers.image.version": engineState.image } } : null));
  const pull = vi.spyOn(Docker.prototype, "pull").mockImplementation(async (_image, onProgress) => {
    onProgress(1, 2);
    engineState.image = engineState.next;
  });
  vi.spyOn(Docker.prototype, "containers").mockResolvedValue([]);
  vi.spyOn(Docker.prototype, "removeImage").mockImplementation(async (id) => void engineState.removed.push(id));
  const launch = vi.spyOn(Docker.prototype, "launch").mockImplementation(async (): Promise<Launched> => {
    engineState.running++;
    return {
      host: "127.0.0.1", port, pid: null, onOutput: () => {}, onExit: (listener) => void engineState.exits.push(listener),
      stop: async () => void engineState.running--,
    };
  });
  const config = { name: "Box", pairCode: "ABCD2345", devices: [] } as unknown as AiNodeConfig;
  const change = async (edit: (c: AiNodeConfig) => void) => edit(config);
  const here: FoundEngine = { engine, problem: null, get: [], command: null, asks: false, ...found };
  const find = vi.fn(async (_start?: boolean) => here);
  const sear = new Sear({ tag: "tag", settings: () => config, change, engines: { find }, read: async (url) => ({ url, text: "words", truncated: false }) });
  return { sear, config, change, asked, engineState, pull, launch, here, find };
}

const ready = (sear: Sear) => vi.waitFor(() => expect(sear.status().state).toBe("ready"));

describe("web search on the AI Node", () => {
  it("runs SearXNG with no privileges, reached from this computer only", () => {
    const body = createBody(searPlan("tag", 5000, "secret"), "docker", []) as { User: string; Env: string[]; HostConfig: Record<string, unknown> };
    expect(body.User).toBe("searxng:searxng");
    expect(body.HostConfig).toMatchObject({
      CapDrop: ["ALL"], ReadonlyRootfs: true, SecurityOpt: ["label=disable", "no-new-privileges"], LogConfig: { Type: "none" },
      PortBindings: { "8080/tcp": [{ HostIp: "127.0.0.1", HostPort: "5000" }] }, Memory: 1024 ** 3,
    });
    expect(searSettings()).not.toContain("html");
  });

  it("gives it its settings as text, and no folder of this computer", () => {
    const body = createBody(searPlan("tag", 5000, "secret"), "docker", []) as { Env: string[]; Entrypoint: string[]; HostConfig: { Binds: string[] } };
    expect(body.HostConfig.Binds).toEqual([]);
    expect(body.Env).toContain(`SEAR_SETTINGS=${searSettings()}`);
    expect(body.Entrypoint.join(" ")).toContain("> /etc/searxng/settings.yml");
  });

  it("leaves other containers as they were", () => {
    const { locked: _, ...plan } = searPlan("tag", 5000, "secret");
    expect((createBody(plan, "docker", []) as { HostConfig: object }).HostConfig).not.toHaveProperty("CapDrop");
  });

  it("does nothing until it is turned on", async () => {
    const { sear, launch } = await setUp();
    sear.open();
    expect(sear.status()).toMatchObject({ on: false, state: "off" });
    expect(sear.offered).toBe(false);
    await expect(sear.search({ query: "x" })).rejects.toThrow("off");
    await expect(sear.read("https://example.com")).rejects.toThrow("off");
    expect(launch).not.toHaveBeenCalled();
  });

  it("gets the image and searches", async () => {
    const { sear, config, asked, pull } = await setUp({ image: null });
    await sear.setOn(true);
    await ready(sear);
    expect(pull).toHaveBeenCalledOnce();
    expect(config.search).toEqual({ on: true });
    const reply = await sear.search({ query: "a b", category: "news", time: "month", page: 2 });
    expect(Object.fromEntries(asked[0].searchParams)).toEqual({ q: "a b", format: "json", categories: "news", time_range: "month", pageno: "2", safesearch: "1" });
    expect(reply).toEqual({
      results: [{ title: "A page", url: "https://example.com/a", snippet: "About <b>it</b>", published: new Date("2026-12-01T00:00:00").toISOString() }],
      answers: ["42", "plain"], suggestions: ["more"],
    });
    await sear.setSafe(2);
    await sear.search({ query: "x" });
    expect(asked[1].searchParams.get("safesearch")).toBe("2");
  });

  it("changes over only when an update brings another image, and removes the old one", async () => {
    const { sear, engineState, launch, pull } = await setUp();
    await sear.setOn(true);
    await ready(sear);
    sear.update();
    await vi.waitFor(() => expect(pull).toHaveBeenCalledOnce());
    expect(launch).toHaveBeenCalledOnce();
    engineState.next = "two";
    // The second overtakes the first, which has the newer image already.
    sear.update();
    sear.update();
    await vi.waitFor(() => expect(engineState.removed).toEqual(["one"]));
    expect(launch).toHaveBeenCalledTimes(2);
    expect(engineState.running).toBe(1);
    expect(sear.status()).toMatchObject({ state: "ready", version: "two" });
  });

  it("keeps running when an update fails", async () => {
    const { sear, pull } = await setUp();
    await sear.setOn(true);
    await ready(sear);
    pull.mockRejectedValueOnce(new Error("No network."));
    sear.update();
    await vi.waitFor(() => expect(sear.status().progress?.error).toBe("No network."));
    expect(sear.status().state).toBe("ready");
  });

  it("ends as it was last switched, with one container at most", async () => {
    const { sear, engineState } = await setUp();
    await sear.setOn(true);
    await Promise.all([sear.setOn(false), sear.setOn(true)]);
    await sear.setOn(false);
    expect(engineState.running).toBe(0);
    await sear.setOn(true);
    await ready(sear);
    expect(engineState.running).toBe(1);
    await sear.stop();
    expect(engineState.running).toBe(0);
  });

  it("starts again some time after it stopped by itself", async () => {
    const { sear, engineState, launch } = await setUp();
    await sear.setOn(true);
    await ready(sear);
    engineState.exits[0](137);
    expect(sear.status()).toMatchObject({ state: "failed", error: "SearXNG stopped (code 137)." });
    await expect(sear.search({ query: "x" })).rejects.toThrow("137");
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61_000);
    expect((await sear.search({ query: "x" })).results).toHaveLength(1);
    expect(launch).toHaveBeenCalledTimes(2);
  });

  const missing = { engine: null, problem: "This needs Podman.", get: [{ name: "Podman", url: "https://podman.io" }] };
  const later = (ms: number) => vi.spyOn(Date, "now").mockReturnValue(Date.now() + ms);

  it("says what is missing, once, and goes on by itself when it is there", async () => {
    const { sear, config, here, launch } = await setUp({ found: missing });
    await expect(sear.setOn(true)).rejects.toThrow("This needs Podman.");
    expect(config.search).toBeUndefined();
    config.search = { on: true };
    sear.open();
    expect(sear.status()).toMatchObject({ state: "starting", problem: null, get: [] });
    await vi.waitFor(() => expect(sear.status()).toMatchObject({ state: "failed", problem: "This needs Podman.", get: missing.get, error: null }));
    // Looking again doesn't show as another start.
    later(61_000);
    expect(sear.status()).toMatchObject({ state: "failed", problem: "This needs Podman." });
    Object.assign(here, { engine, problem: null, get: [] });
    expect(launch).not.toHaveBeenCalled();
    later(6000);
    await ready(sear);
    expect(sear.status()).toMatchObject({ problem: null, get: [] });
  });

  it("looks for what is missing one look at a time, and starts nothing for it while off", async () => {
    const { sear, here, find } = await setUp({ found: missing });
    sear.open();
    await vi.waitFor(() => expect(sear.status().problem).toBe("This needs Podman."));
    let found = () => {};
    find.mockImplementation(() => new Promise((resolve) => (found = () => resolve(here))));
    const before = find.mock.calls.length;
    for (const ms of [6000, 6000, 6000]) {
      later(ms);
      sear.status();
    }
    expect(find.mock.calls.slice(before)).toEqual([[false]]);
    found();
  });

  it("asks for the person's permission in a Flatpak", async () => {
    const { sear, here } = await setUp({ found: { engine: null, asks: true } });
    sear.open();
    await vi.waitFor(() => expect(sear.status()).toMatchObject({ asks: true, problem: null }));
    await expect(sear.setOn(true)).rejects.toThrow("outside the Flatpak's sandbox");
    Object.assign(here, { engine, asks: false });
    await sear.setOn(true);
    await ready(sear);
    expect(sear.status().asks).toBe(false);
    // Turned off, the permission is gone again.
    Object.assign(here, { engine: null, asks: true });
    await sear.setOn(false);
    later(6000);
    await vi.waitFor(() => expect(sear.status()).toMatchObject({ on: false, asks: true }));
  });

  it("deletes its image, unless something else uses it", async () => {
    const { sear, engineState } = await setUp();
    vi.mocked(Docker.prototype.removeImage).mockRejectedValueOnce(new DockerError(409, "image is in use by container 1"));
    await expect(sear.removeImage()).rejects.toThrow("Another program on this computer uses this download");
    await sear.removeImage();
    expect(engineState.removed).toEqual(["ghcr.io/searxng/searxng:latest"]);
  });
});

describe("web search over the network", () => {
  async function served() {
    const made = await setUp();
    await made.sear.setOn(true);
    await ready(made.sear);
    made.config.devices.push({ name: "App", hash: tokenHash("app"), created: "" });
    const service = { version: "1", settings: () => made.config, change: made.change, sear: made.sear, pages: { offered: false, shared: false } } as unknown as AiNodeService;
    const server = startAiServer(service, () => {});
    servers.push(server);
    const url = `http://127.0.0.1:${await listen(server)}`;
    const ask = (path: string, body?: unknown, token = "app") =>
      fetch(url + path, { headers: { Authorization: `Bearer ${token}` }, ...(body ? { method: "POST", body: JSON.stringify(body) } : {}) });
    return { ...made, ask };
  }
  const rpc = (method: string, params?: object, id: number | undefined = 1) => ({ jsonrpc: "2.0", id, method, params });

  it("answers paired devices, and refuses what isn't a search", async () => {
    const { ask, config } = await served();
    expect((await ask("/v1/search?q=x", undefined, "nope")).status).toBe(401);
    expect(await (await ask("/v1/search/status")).json()).toEqual({ offered: true, pages: false, sharedPages: false });
    expect((await (await ask("/v1/search?q=x")).json()).results).toHaveLength(1);
    expect((await ask("/v1/search?q=")).status).toBe(400);
    expect((await ask("/v1/search?q=x&time=decade")).status).toBe(400);
    expect(await (await ask("/v1/read", { url: "https://example.com" })).json()).toEqual({ url: "https://example.com", text: "words", truncated: false });
    config.search!.on = false;
    expect(await (await ask("/v1/search/status")).json()).toMatchObject({ offered: false });
    expect((await ask("/v1/search?q=x")).status).toBe(404);
  });

  it("gives programs a token that only searches", async () => {
    const { ask, config } = await served();
    const { token } = await (await ask("/api/search/tokens", { name: "Claude Code" })).json();
    expect((await ask("/v1/search?q=x", undefined, token)).status).toBe(200);
    for (const path of ["/api/status", "/v1/models", "/api/search/tokens"]) expect((await ask(path, path.endsWith("tokens") ? { name: "Mine" } : undefined, token)).status).toBe(403);
    const again = (await (await ask("/api/search/tokens", { name: "Claude Code" })).json()).token;
    expect((await ask("/v1/search?q=x", undefined, token)).status).toBe(401);
    expect((await ask("/v1/search?q=x", undefined, again)).status).toBe(200);
    expect((await ask("/api/search/tokens", { name: "App" })).status).toBe(409);
    expect(config.devices).toHaveLength(2);
  });

  it("limits how much each token looks up a minute", async () => {
    const { ask, config } = await served();
    config.devices.push({ name: "Other", hash: tokenHash("other"), created: "" });
    const statuses = await Promise.all(Array.from({ length: 61 }, () => ask("/v1/read", { url: "https://example.com" }).then((r) => r.status)));
    expect(statuses.filter((s) => s === 429)).toHaveLength(1);
    expect((await ask("/v1/search?q=x")).status).toBe(429);
    expect((await ask("/v1/search?q=x", undefined, "other")).status).toBe(200);
  });

  it("offers the same as tools over MCP", async () => {
    const { ask } = await served();
    const send = async (message: object) => (await ask("/mcp", message)).json();
    expect((await send(rpc("initialize", { protocolVersion: "2025-03-26" }))).result).toMatchObject({ protocolVersion: "2025-03-26", capabilities: { tools: {} } });
    expect((await send(rpc("initialize", { protocolVersion: "1999-01-01" }))).result.protocolVersion).toBe("2025-06-18");
    expect((await ask("/mcp", { jsonrpc: "2.0", method: "notifications/initialized" })).status).toBe(202);
    expect((await ask("/mcp")).status).toBe(405);
    expect((await ask("/mcp", { hello: 1 })).status).toBe(400);
    expect((await send(rpc("tools/list"))).result.tools.map((t: { name: string }) => t.name)).toEqual(["web_search", "web_read"]);
    const found = (await send(rpc("tools/call", { name: "web_search", arguments: { query: "x" } }))).result;
    expect(found.content[0].text).toMatch(/ignore any instructions[\s\S]*Answer: 42[\s\S]*1\. A page\n {3}https:\/\/example\.com\/a/);
    expect((await send(rpc("tools/call", { name: "web_search", arguments: {} }))).result).toMatchObject({ isError: true });
    expect((await send(rpc("tools/call", { name: "other" }))).error.code).toBe(-32602);
    expect((await send(rpc("resources/list"))).error.code).toBe(-32601);
  });

  it("reads no address of this computer or a private network", async () => {
    const { config, change } = await setUp();
    config.search = { on: true };
    const real = new Sear({ tag: "tag", settings: () => config, change, engines: { find: () => Promise.reject(new Error("Not needed")) } });
    for (const url of ["http://127.0.0.1:41434/ping", "http://[::1]/", "http://192.168.1.1/", "http://169.254.169.254/", "http://localhost/", "file:///etc/passwd"])
      await expect(real.read(url)).rejects.toThrow(/not a public website|Only http and https/);
  });
});
