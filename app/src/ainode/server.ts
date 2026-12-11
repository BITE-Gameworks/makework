// The AI Node on the network (docs/ai.md, AI Node): an OpenAI-compatible server for its running models, which is
// what the app and nodes use it as, and the routes the app manages it through. Everything but `/ping` and `/pair`
// needs a paired device's token.
import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { newPairCode, newToken, tokenHash } from "./config";
import { otherModels, otherTarget } from "./others";
import type { AiNodeService } from "./service";

const apiBodyMax = 64 * 1024;
// Chats carry pictures.
const proxyBodyMax = 32 * 1024 * 1024;
const pairTriesPerMinute = 5;
const repoPattern = /^[\w.-]+\/[\w.-]+$/;

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Authorization, Content-Type",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  // Chrome asks before a public page reaches a private address.
  "Access-Control-Allow-Private-Network": "true",
  "Access-Control-Max-Age": "600",
};

function send(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" });
  response.end(JSON.stringify(body));
}

function readBody(request: IncomingMessage, max: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > max) {
        reject(new HttpError(413, "The request is too large."));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks)));
    request.on("error", reject);
  });
}

async function json(request: IncomingMessage): Promise<Record<string, unknown>> {
  const body = await readBody(request, apiBodyMax);
  try {
    const value = body.length ? JSON.parse(String(body)) : {};
    if (!value || typeof value !== "object") throw new Error();
    return value as Record<string, unknown>;
  } catch {
    throw new HttpError(400, "The request is not JSON.");
  }
}

function sameText(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

// Passes a request on to a model's server on this computer, the answer streamed back as it comes.
function forward(host: string, port: number, path: string, method: string, body: Buffer | null, response: ServerResponse, onClose: (stop: () => void) => void): void {
  const upstream = httpRequest({
    host, port, path, method,
    headers: body ? { "Content-Type": "application/json", "Content-Length": body.length } : {},
  }, (answer) => {
    response.writeHead(answer.statusCode ?? 502, { ...cors, "Content-Type": answer.headers["content-type"] ?? "application/json" });
    answer.pipe(response);
  });
  upstream.on("error", (e) => {
    if (!response.headersSent) send(response, 502, { error: { message: `The model's server failed: ${e.message}` } });
    else response.destroy();
  });
  // A client that goes away stops the work (llama-server stops generating when its connection closes).
  onClose(() => upstream.destroy());
  upstream.end(body ?? undefined);
}

export function startAiServer(service: AiNodeService, onPaired: (name: string) => void): Server {
  let pairTries: number[] = [];

  const authorized = (request: IncomingMessage) => {
    const token = /^Bearer (.+)$/.exec(request.headers.authorization ?? "")?.[1];
    if (!token) return false;
    const hash = tokenHash(token);
    return service.settings().devices.some((d) => sameText(d.hash, hash));
  };

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? "/", "http://ai-node");
    const path = url.pathname;
    const method = request.method ?? "GET";
    if (method === "OPTIONS") {
      response.writeHead(204, cors).end();
      return;
    }
    if (path === "/ping") return send(response, 200, { app: "makework-ai", name: service.settings().name, version: service.version });
    if (path === "/pair" && method === "POST") {
      const now = Date.now();
      pairTries = pairTries.filter((t) => now - t < 60_000);
      if (pairTries.length >= pairTriesPerMinute) throw new HttpError(429, "Too many tries. Wait a minute.");
      const body = await json(request);
      if (!sameText(String(body.code ?? "").toUpperCase().replace(/[^A-Z0-9]/g, ""), service.settings().pairCode)) {
        pairTries.push(now);
        throw new HttpError(403, "That code is not this AI Node's.");
      }
      const name = String(body.name ?? "").trim().slice(0, 80) || "A device";
      const token = newToken();
      await service.change((c) => {
        c.devices.push({ name, hash: tokenHash(token), created: new Date().toISOString() });
        c.pairCode = newPairCode();
      });
      onPaired(name);
      return send(response, 200, { token, name: service.settings().name });
    }
    if (!authorized(request)) throw new HttpError(401, "Pair with this AI Node first.");

    // OpenAI-compatible, for the app's sources.
    if (path === "/health") return send(response, 200, { status: "ok" });
    if (path === "/v1/models" && method === "GET") {
      // Stopped models are listed too: a request starts them.
      const lists = await Promise.all(service.settings().models.map(({ id }) => {
        const run = service.ready(id);
        if (!run) return [{ id, object: "model" }];
        return fetch(`${run.url}/v1/models`, { signal: AbortSignal.timeout(5000) }).then((r) => r.json(), () => null)
          .then((d: { data?: unknown[] } | null) => (d?.data ?? [{ id }]).slice(0, 1).map((m) => ({ ...m as object, id })));
      }));
      const others = (await otherModels()).flatMap((o) => o.models.map((model) => ({ id: `${o.id}/${model}`, object: "model", owned_by: o.label })));
      return send(response, 200, { object: "list", data: [...lists.flat(), ...others] });
    }
    if (path === "/props" && method === "GET") {
      const name = url.searchParams.get("model");
      const runs = service.readyRuns();
      const run = name ? service.ready(name) : runs.length === 1 ? runs[0] : null;
      // Each model has one slot of its own, so the app may send one request per running model at once.
      if (!run) {
        // A stopped model starts on its first request; its context is known from its settings already.
        const stopped = name ? service.settings().models.find((m) => m.id === name) : null;
        return send(response, 200, { total_slots: Math.max(1, runs.length), ...(stopped ? { default_generation_settings: { n_ctx: stopped.context } } : {}) });
      }
      const props = await fetch(`${run.url}/props`, { signal: AbortSignal.timeout(5000) }).then((r) => r.json(), () => ({}));
      return send(response, 200, { ...props, total_slots: Math.max(1, runs.length) });
    }
    if ((path === "/v1/chat/completions" || path === "/v1/embeddings") && method === "POST") {
      const body = await readBody(request, proxyBodyMax);
      let model = "";
      try {
        model = String(JSON.parse(String(body)).model ?? "");
      } catch {
        throw new HttpError(400, "The request is not JSON.");
      }
      const stopWhenGone = (stop: () => void) => response.on("close", () => {
        if (!response.writableFinished) stop();
      });
      // The AI Node's own model names never hold a "/" (service.ts modelId).
      const other = otherTarget(model);
      if (other) {
        const passed = Buffer.from(JSON.stringify({ ...JSON.parse(String(body)), model: other.model }));
        forward(other.server.host, other.server.port, path, "POST", passed, response, stopWhenGone);
        return;
      }
      const runs = service.readyRuns();
      const run = model ? await service.ensure(model).catch((e: Error) => {
        throw new HttpError(503, e.message);
      }) : runs.length === 1 ? runs[0] : null;
      if (!run) throw new HttpError(404, model ? `There is no model ${model} on this AI Node.` : "Name a model.");
      service.used(run.settings.id);
      forward("127.0.0.1", run.port, path, "POST", body, response, stopWhenGone);
      return;
    }

    // Managing the AI Node, from the app.
    if (path === "/api/status" && method === "GET") return send(response, 200, { ...service.status(), others: await otherModels() });
    if (path === "/api/hardware" && method === "POST") return send(response, 200, await service.refreshHardware());
    if (path === "/api/models/stop-all" && method === "POST") {
      service.stopAll();
      return send(response, 200, {});
    }
    if (path === "/api/llama/remove" && method === "POST") {
      await service.removeLlama();
      return send(response, 200, {});
    }
    if (path === "/api/hf/recommended" && method === "GET") return send(response, 200, await service.recommended());
    if (path === "/api/llama/install" && method === "POST") {
      service.startInstall();
      return send(response, 200, {});
    }
    if (path === "/api/settings" && method === "POST") {
      const body = await json(request);
      await service.change((c) => {
        if (typeof body.hfToken === "string") {
          if (body.hfToken.trim()) c.hfToken = body.hfToken.trim();
          else delete c.hfToken;
        }
        if (typeof body.name === "string" && body.name.trim()) c.name = body.name.trim().slice(0, 80);
      });
      const memory = (value: unknown) => (value === null ? null : typeof value === "number" && Number.isFinite(value) ? value : undefined);
      await service.setMemory({ graphicsBudget: memory(body.graphicsBudget), idleMinutes: memory(body.idleMinutes) });
      return send(response, 200, {});
    }
    if (path === "/api/hf/search" && method === "GET") return send(response, 200, await service.search(url.searchParams.get("q") ?? ""));
    if (path === "/api/hf/choices" && method === "GET") {
      const repo = url.searchParams.get("repo") ?? "";
      if (!repoPattern.test(repo)) throw new HttpError(400, "Not a model name.");
      return send(response, 200, await service.choices(repo));
    }
    if (path === "/api/models" && method === "POST") {
      const body = await json(request);
      const repo = String(body.repo ?? "");
      if (!repoPattern.test(repo)) throw new HttpError(400, "Not a model name.");
      return send(response, 200, { id: await service.startDownload(repo, String(body.quant ?? "")) });
    }
    const download = /^\/api\/downloads\/([^/]+)$/.exec(path);
    if (download && method === "DELETE") {
      service.dropDownload(decodeURIComponent(download[1]));
      return send(response, 200, {});
    }
    const model = /^\/api\/models\/([^/]+)(?:\/(start|stop))?$/.exec(path);
    if (model) {
      const id = decodeURIComponent(model[1]);
      if (model[2] === "start" && method === "POST") await service.start(id);
      else if (model[2] === "stop" && method === "POST") service.stop(id);
      else if (!model[2] && method === "DELETE") await service.remove(id);
      else if (!model[2] && method === "POST") {
        const body = await json(request);
        await service.update(id, {
          ...(typeof body.context === "number" ? { context: body.context } : {}),
          ...(typeof body.autostart === "boolean" ? { autostart: body.autostart } : {}),
        });
      } else throw new HttpError(405, "Not allowed.");
      return send(response, 200, {});
    }
    throw new HttpError(404, "Not found.");
  }

  const server = createServer((request, response) => {
    handle(request, response).catch((e: unknown) => {
      if (response.headersSent) return response.destroy();
      const status = e instanceof HttpError ? e.status : 500;
      send(response, status, { error: { message: e instanceof Error ? e.message : String(e) } });
    });
  });
  return server;
}
