import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startAiServer } from "../../src/ainode/server";
import { tokenHash, type AiNodeConfig, type PairedDevice } from "../../src/ainode/config";
import { ModelUse } from "../../src/ainode/modelUse";
import type { JobProgress } from "../../src/ainode/sdcpp";
import type { AiNodeService } from "../../src/ainode/service";

const listen = (server: Server) => new Promise<string>((resolve) => server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)));

describe("AI Node server", () => {
  const servers: Server[] = [];
  afterEach(() => servers.splice(0).forEach((s) => s.close()));

  async function setUp() {
    // A model's llama-server: says which model and what it was sent, once `answer.after` is over.
    const answer = { after: Promise.resolve() };
    const upstream = createServer((request, response) => {
      let body = "";
      request.on("data", (c) => (body += c));
      request.on("end", () => void answer.after.then(() =>
        response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ path: request.url, sent: JSON.parse(body || "{}") }))));
    });
    servers.push(upstream);
    const upstreamPort = Number(new URL(await listen(upstream)).port);
    const config = { name: "Box", pairCode: "ABCD2345", devices: [], models: [{ id: "small", context: 8000 }] } as unknown as AiNodeConfig;
    const use = new ModelUse();
    const run = { host: "127.0.0.1", port: upstreamPort, url: `http://127.0.0.1:${upstreamPort}`, settings: { id: "small" } };
    const service = {
      version: "1", settings: () => config,
      change: async (edit: (c: AiNodeConfig) => void) => edit(config),
      status: () => ({}), readyRuns: () => [run], ready: (id: string) => (id === "small" ? run : null),
      ensure: async (id: string) => (id === "small" ? run : null), use, textCards: () => "RTX",
    } as unknown as AiNodeService;
    const paired: string[] = [];
    const server = startAiServer(service, (name) => paired.push(name));
    servers.push(server);
    return { url: await listen(server), config, paired, use, answer };
  }

  it("tells how far an image request is while it runs", async () => {
    let finish!: () => void;
    const service = {
      version: "1", settings: () => ({ name: "Box", pairCode: "ABCD2345", devices: [] }), change: async (edit: (c: AiNodeConfig) => void) => edit(service.settings() as never),
      generate: (_m: string, _l: unknown, _r: unknown, _s: AbortSignal, onProgress?: (p: JobProgress) => void) => {
        onProgress?.({ stage: "sampling", share: 0.25 });
        return new Promise<string[]>((resolve) => (finish = () => resolve(["AAAA"])));
      },
    };
    const config = service.settings() as unknown as AiNodeConfig;
    service.settings = () => config as never;
    const server = startAiServer(service as unknown as AiNodeService, () => {});
    servers.push(server);
    const url = await listen(server);
    const { token } = await (await post(`${url}/pair`, { code: "ABCD2345", name: "Laptop" })).json();
    const progress = async () => (await (await fetch(`${url}/v1/images/progress?id=job`, { headers: { Authorization: `Bearer ${token}` } })).json()).progress;
    expect(await progress()).toBeNull();
    const made = post(`${url}/v1/images/generations`, { model: "sdxl", prompt: "a fox", progress_id: "job" }, token);
    await vi.waitFor(async () => expect(await progress()).toEqual({ stage: "sampling", share: 0.25 }));
    finish();
    expect((await made).status).toBe(200);
    expect(await progress()).toBeNull();
  });

  it("shows what runs for whom, and stops it", async () => {
    const { url, config, answer } = await setUp();
    config.devices.push({ name: "Laptop", hash: tokenHash("t"), created: "" });
    const headers = { Authorization: "Bearer t" };
    const status = Object.assign(answer, { after: new Promise<void>(() => {}) });
    expect(status).toBe(answer);
    const asked = post(`${url}/v1/chat/completions?for=Ada`, { model: "small" }, "t");
    const activity = async () => (await (await fetch(`${url}/api/status`, { headers })).json()).activity;
    await vi.waitFor(async () => expect(await activity()).toMatchObject([{ kind: "text", model: "small", who: "Ada", state: "working", card: "RTX" }]));
    const [{ id }] = await activity();
    expect((await fetch(`${url}/api/activity/${id}`, { method: "DELETE", headers })).status).toBe(200);
    expect((await asked).status).toBe(503);
    await vi.waitFor(async () => expect(await activity()).toMatchObject([{ state: "stopped" }]));
    expect((await fetch(`${url}/api/activity/${id}`, { method: "DELETE", headers })).status).toBe(404);
  });

  it("stops a sound being made when its job is deleted", async () => {
    const config = { name: "Box", pairCode: "ABCD2345", devices: [{ name: "Laptop", hash: tokenHash("t"), created: "" }] } as unknown as AiNodeConfig;
    let signal: AbortSignal | undefined;
    const service = {
      version: "1", settings: () => config, change: async (edit: (c: AiNodeConfig) => void) => edit(config), status: () => ({}), readyRuns: () => [],
      audio: {
        installed: () => [{ id: "rain", name: "Rain", spec: { kind: "effect", edits: [] } }],
        make: (_id: string, _request: unknown, stop: AbortSignal) => new Promise((_, reject) => {
          signal = stop;
          stop.addEventListener("abort", () => reject(new Error("Stopped.")));
        }),
      },
    } as unknown as AiNodeService;
    const server = startAiServer(service, () => {});
    servers.push(server);
    const url = await listen(server);
    const headers = { Authorization: "Bearer t" };
    const { id } = await (await post(`${url}/v1/audio/jobs`, { model: "rain", action: "make", prompt: "rain" }, "t")).json();
    expect(signal?.aborted).toBe(false);
    expect((await fetch(`${url}/v1/audio/jobs/${id}`, { method: "DELETE", headers })).status).toBe(200);
    expect(signal?.aborted).toBe(true);
    await vi.waitFor(async () => expect((await (await fetch(`${url}/api/status`, { headers })).json()).activity).toMatchObject([{ kind: "audio", state: "stopped" }]));
  });

  const post = (url: string, body: unknown, token?: string) =>
    fetch(url, { method: "POST", headers: token ? { Authorization: `Bearer ${token}` } : {}, body: JSON.stringify(body) });

  it("pairs once per code and takes only paired tokens", async () => {
    const { url, config, paired } = await setUp();
    expect(await (await fetch(`${url}/ping`)).json()).toMatchObject({ app: "makework-ai", name: "Box" });
    expect((await fetch(`${url}/v1/models`)).status).toBe(401);
    const reply = await (await post(`${url}/pair`, { code: "abcd-2345", name: "Laptop" })).json();
    expect(typeof reply.token).toBe("string");
    expect(paired).toEqual(["Laptop"]);
    expect(config.pairCode).not.toBe("ABCD2345");
    expect((await post(`${url}/pair`, { code: "ABCD2345", name: "Again" })).status).toBe(403);
    expect((await fetch(`${url}/v1/models`, { headers: { Authorization: "Bearer nope" } })).status).toBe(401);
    const sent = await (await post(`${url}/v1/chat/completions`, { model: "small", messages: [] }, reply.token)).json();
    expect(sent).toEqual({ path: "/v1/chat/completions", sent: { model: "small", messages: [] } });
    expect((await post(`${url}/v1/chat/completions`, { model: "big", messages: [] }, reply.token)).status).toBe(404);
  });

  describe("programs", () => {
    async function withPrograms() {
      const made = await setUp();
      made.config.devices.push({ name: "App", hash: tokenHash("app"), created: "" });
      const ask = (path: string, token: string, body?: unknown, method = body ? "POST" : "GET") =>
        fetch(made.url + path, { method, headers: { Authorization: `Bearer ${token}` }, ...(body ? { body: JSON.stringify(body) } : {}) });
      const tokenFor = async (name: string, only: string) => (await (await ask("/api/programs", "app", { name, only })).json()).token as string;
      return { ...made, ask, tokenFor };
    }
    const chat = { model: "small", messages: [] };

    it("get a token that only uses the text models", async () => {
      const { ask, tokenFor, config } = await withPrograms();
      const token = await tokenFor("OpenCode", "models");
      expect((await ask("/v1/chat/completions", token, chat)).status).toBe(200);
      expect((await ask("/v1/embeddings", token, { model: "small", input: "x" })).status).toBe(200);
      for (const path of ["/v1/models", "/props?model=small", "/health"]) expect((await ask(path, token)).status).not.toBe(403);
      for (const path of ["/api/status", "/v1/images/models", "/v1/search?q=x", "/v1/voices"]) expect((await ask(path, token)).status).toBe(403);
      for (const path of ["/api/programs", "/api/search/tokens", "/api/settings", "/api/models", "/v1/images/generations", "/v1/page", "/mcp"])
        expect((await ask(path, token, { name: "Mine", only: "models" })).status).toBe(403);
      expect((await ask("/api/models/small", token, undefined, "DELETE")).status).toBe(403);
      expect(config.devices.map((d) => d.name)).toEqual(["App", "OpenCode"]);
    });

    it("keep a token for each use, and lose it when it's replaced or removed", async () => {
      const { ask, tokenFor } = await withPrograms();
      const works = async (token: string) => (await ask("/v1/chat/completions", token, chat)).status;
      const searches = await tokenFor("OpenCode", "search");
      const first = await tokenFor("OpenCode", "models");
      const second = await tokenFor(" OpenCode ", "models");
      expect([await works(first), await works(second), await works(searches)]).toEqual([401, 200, 403]);
      expect((await ask("/api/programs", "app", { name: "OpenCode", only: "models" }, "DELETE")).status).toBe(200);
      expect([await works(second), await works(searches)]).toEqual([401, 403]);
    });

    it("can't take a paired device's name, remove it, or ask for a use that doesn't exist", async () => {
      const { ask, config } = await withPrograms();
      expect((await ask("/api/programs", "app", { name: "App", only: "models" })).status).toBe(409);
      expect((await ask("/api/programs", "app", { name: " ", only: "models" })).status).toBe(400);
      expect((await ask("/api/programs", "app", { name: "OpenCode", only: "everything" })).status).toBe(400);
      expect((await ask("/api/programs", "app", { name: "App" }, "DELETE")).status).toBe(400);
      await ask("/api/programs", "app", { name: "App", only: "models" }, "DELETE");
      expect(config.devices.map((d) => d.name)).toEqual(["App"]);
    });

    it("are refused with a token for a use this version doesn't know", async () => {
      const { ask, config } = await withPrograms();
      config.devices.push({ name: "Later", hash: tokenHash("later"), created: "", only: "pictures" } as unknown as PairedDevice);
      for (const path of ["/v1/models", "/api/status", "/v1/search?q=x"]) expect((await ask(path, "later")).status).toBe(403);
    });
  });

  it("keeps a model in use while it answers, until the answer ends or whoever asked leaves", async () => {
    const { url, config, use, answer } = await setUp();
    config.devices.push({ name: "App", hash: tokenHash("app"), created: "" });
    let finish!: () => void;
    answer.after = new Promise((resolve) => (finish = resolve));
    const leaving = new AbortController();
    const send = (signal?: AbortSignal) =>
      fetch(`${url}/v1/chat/completions`, { method: "POST", headers: { Authorization: "Bearer app" }, body: JSON.stringify({ model: "small" }), signal });
    const unused = () => use.unusedFor("small", -1);
    expect(unused()).toBe(true);
    const left = send(leaving.signal).catch(() => "left");
    const stayed = send();
    await vi.waitFor(() => expect(unused()).toBe(false));
    leaving.abort();
    expect(await left).toBe("left");
    await new Promise((done) => setTimeout(done, 50));
    expect(unused()).toBe(false);
    finish();
    await (await stayed).text();
    await vi.waitFor(() => expect(unused()).toBe(true));
  });

  it("stops taking codes after a few wrong ones", async () => {
    const { url } = await setUp();
    for (let i = 0; i < 5; i++) expect((await post(`${url}/pair`, { code: "WRONG" })).status).toBe(403);
    expect((await post(`${url}/pair`, { code: "ABCD2345" })).status).toBe(429);
  });
});
