import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startAiServer } from "../../src/ainode/server";
import type { AiNodeConfig } from "../../src/ainode/config";
import type { JobProgress } from "../../src/ainode/sdcpp";
import type { AiNodeService } from "../../src/ainode/service";

const listen = (server: Server) => new Promise<string>((resolve) => server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)));

describe("AI Node server", () => {
  const servers: Server[] = [];
  afterEach(() => servers.splice(0).forEach((s) => s.close()));

  async function setUp() {
    // A model's llama-server: says which model and what it was sent.
    const upstream = createServer((request, response) => {
      let body = "";
      request.on("data", (c) => (body += c));
      request.on("end", () => response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ path: request.url, sent: JSON.parse(body || "{}") })));
    });
    servers.push(upstream);
    const upstreamPort = Number(new URL(await listen(upstream)).port);
    const config = { name: "Box", pairCode: "ABCD2345", devices: [] } as unknown as AiNodeConfig;
    const run = { host: "127.0.0.1", port: upstreamPort, url: `http://127.0.0.1:${upstreamPort}`, settings: { id: "small" } };
    const service = {
      version: "1", settings: () => config,
      change: async (edit: (c: AiNodeConfig) => void) => edit(config),
      readyRuns: () => [run], ready: (id: string) => (id === "small" ? run : null),
      ensure: async (id: string) => (id === "small" ? run : null), used: () => {},
    } as unknown as AiNodeService;
    const paired: string[] = [];
    const server = startAiServer(service, (name) => paired.push(name));
    servers.push(server);
    return { url: await listen(server), config, paired };
  }

  it("tells how far an image request is while it runs", async () => {
    let finish!: () => void;
    const service = {
      version: "1", settings: () => ({ name: "Box", pairCode: "ABCD2345", devices: [] }), change: async (edit: (c: AiNodeConfig) => void) => edit(service.settings() as never),
      generate: (_m: string, _l: unknown, _r: unknown, _s: AbortSignal, onProgress?: (p: JobProgress) => void) => {
        onProgress?.({ stage: "sampling", done: 5, total: 20 });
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

  it("stops taking codes after a few wrong ones", async () => {
    const { url } = await setUp();
    for (let i = 0; i < 5; i++) expect((await post(`${url}/pair`, { code: "WRONG" })).status).toBe(403);
    expect((await post(`${url}/pair`, { code: "ABCD2345" })).status).toBe(429);
  });
});
