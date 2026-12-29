// Lets other programs on this computer (OpenCode) use every language model MakeWork reaches: an OpenAI-compatible server
// on 127.0.0.1 with a token of its own. The page knows the models (src/core/ai/programs.ts). It names the server a chat goes
// on to as it is, or answers it itself where the model is reached over a workspace. No Electron imports, so tests can run it.
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import { pipeline } from "node:stream";

const maxBody = 16 * 1024 * 1024;
// A program may give up on a connection that stays silent, and a model can take minutes.
const aliveMs = 10_000;

const same = (given, wanted) => {
  const [a, b] = [Buffer.from(given ?? ""), Buffer.from(wanted)];
  return a.length === b.length && timingSafeEqual(a, b);
};

async function readBody(request) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBody) throw new Error("Too large.");
    chunks.push(chunk);
  }
  const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("Not an object.");
  return body;
}

// A whole answer as the events of a streamed one, for programs that asked for a stream.
function* events({ message, finish_reason, usage }, model, withUsage) {
  const about = { id: `chatcmpl-${randomUUID()}`, object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model };
  const delta = { ...message, ...(Array.isArray(message.tool_calls) ? { tool_calls: message.tool_calls.map((call, index) => ({ index, ...call })) } : {}) };
  yield { ...about, choices: [{ index: 0, delta, finish_reason: null }] };
  yield { ...about, choices: [{ index: 0, delta: {}, finish_reason }] };
  if (withUsage) yield { ...about, choices: [], usage };
}

// `file`: keeps the token while programs may use the models. `ask(request)`: the page's answer (ProgramRequest in
// src/core/desktopTypes.ts).
export function createProgramModels({ file, port: preferredPort, ask }) {
  let server = null;
  let token = null;

  const listen = (at) => new Promise((resolve, reject) => {
    const s = http.createServer((request, response) => void handle(request, response).catch(() => response.destroy()));
    s.once("error", reject);
    s.listen(at, "127.0.0.1", () => resolve(s));
  });
  const access = () => (server ? { url: `http://127.0.0.1:${server.address().port}/v1`, token } : null);
  // The same port each run, so a program's saved address keeps working; another one when it is taken.
  async function start() {
    server ??= await listen(preferredPort).catch(() => listen(0));
    return access();
  }

  const send = (response, status, body) => void response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
  const refuse = (response, status, message) => send(response, status, { error: { message, type: status < 500 ? "invalid_request_error" : "server_error", code: status } });

  async function handle(request, response) {
    // A web page could reach the port, but browsers send an Origin and the page's host.
    const host = (request.headers.host ?? "").replace(/:\d+$/, "");
    if (!["127.0.0.1", "localhost"].includes(host) || request.headers.origin) return refuse(response, 403, "Only programs on this computer.");
    if (!token || !same(/^Bearer (.+)$/.exec(request.headers.authorization ?? "")?.[1], token))
      return refuse(response, 401, "Copy the token from MakeWork: Settings > AI, Other programs.");
    const at = `${request.method} ${(request.url ?? "").split("?")[0]}`;
    if (at === "GET /v1/models") {
      const { models, error } = await ask({ do: "models" }).catch(unreached);
      return error ? refuse(response, error.status, error.message) : send(response, 200, { object: "list", data: models.map((id) => ({ id, object: "model", owned_by: "makework" })) });
    }
    if (at !== "POST /v1/chat/completions") return refuse(response, 404, "Only /v1/models and /v1/chat/completions.");
    const body = await readBody(request).catch(() => null);
    if (!body) return refuse(response, 400, "The request isn't JSON, or is too large.");
    return chat(body, response);
  }

  const unreached = (e) => ({ error: { status: 503, message: String(e?.message ?? e) } });

  async function chat(body, response) {
    const id = randomUUID();
    const model = String(body.model ?? "");
    let left = false;
    const alive = body.stream ? setInterval(() => {
      if (!response.headersSent) response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
      response.write(": waiting\n\n");
    }, aliveMs) : null;
    const onClose = () => {
      left = true;
      void ask({ do: "stop", id }).catch(() => {});
    };
    response.once("close", onClose);
    const answer = await ask({ do: "chat", id, model, body }).catch(unreached);
    clearInterval(alive);
    response.off("close", onClose);
    if (left) return;
    if (answer.server) return passOn(answer.server, body, response);
    if (!body.stream) {
      if (answer.error) return refuse(response, answer.error.status, answer.error.message);
      const { message, finish_reason, usage } = answer.completion;
      return send(response, 200, {
        id: `chatcmpl-${id}`, object: "chat.completion", created: Math.floor(Date.now() / 1000), model, choices: [{ index: 0, message, finish_reason }], usage,
      });
    }
    if (answer.error && !response.headersSent) return refuse(response, answer.error.status, answer.error.message);
    if (!response.headersSent) response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
    const parts = answer.error ? [{ error: { message: answer.error.message } }] : events(answer.completion, model, !!body.stream_options?.include_usage);
    for (const part of parts) response.write(`data: ${JSON.stringify(part)}\n\n`);
    response.end("data: [DONE]\n\n");
  }

  // The program's request as it is, to the model's own server; its answer comes back as it is written.
  function passOn({ url, key, model }, body, response) {
    const to = new URL(`${url}/v1/chat/completions`);
    const headers = { "Content-Type": "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}) };
    const out = (to.protocol === "https:" ? https : http).request(to, { method: "POST", headers }, (answer) => {
      if (!response.headersSent) response.writeHead(answer.statusCode, { "Content-Type": answer.headers["content-type"] ?? "application/json" });
      pipeline(answer, response, () => {});
    });
    response.once("close", () => out.destroy());
    out.on("error", (e) => {
      if (response.headersSent || response.destroyed) return void response.destroy();
      refuse(response, 502, `The model's server can't be reached: ${e.message}`);
    });
    out.end(JSON.stringify({ ...body, model }));
  }

  return {
    // At the app's start: goes on as it was left.
    async resume() {
      token = await fs.readFile(file, "utf8").then((text) => String(JSON.parse(text).token ?? "") || null, () => null);
      return token ? start() : null;
    },
    // Off forgets the token, so turning it on again shuts out every program that had it.
    async allow(on) {
      if (on) {
        if (!token) {
          token = randomBytes(24).toString("base64url");
          await fs.mkdir(path.dirname(file), { recursive: true });
          await fs.writeFile(file, JSON.stringify({ token }), { mode: 0o600 });
        }
        return start();
      }
      token = null;
      await fs.rm(file, { force: true });
      this.close();
      return null;
    },
    close() {
      server?.close();
      server?.closeAllConnections();
      server = null;
    },
  };
}
