// The workspace connector: a local MCP server (streamable HTTP with JSON answers) that coding agents run in a
// workspace's readable folder use to work in the workspace's channels. The page's coding agent bot does the work
// (agents/connector.ts); this only checks the caller and passes requests on. Each workspace has its own token, kept
// in `.mcp.json` in its folder, which no other device sees. No Electron imports, so tests can run it.
import { randomBytes, timingSafeEqual } from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";

const protocolVersions = ["2025-06-18", "2025-03-26", "2024-11-05"];
const serverName = "makework";
const maxBody = 4 * 1024 * 1024;
const answerMs = 120_000;
const sessionIdleMs = 12 * 60 * 60 * 1000;
const identityTools = [
  { name: "coders_list", description: "List the Coding agents hosted here, their ids and the one serving this session.",
    annotations: { readOnlyHint: true }, inputSchema: { type: "object", properties: {} } },
  { name: "coder_select", description: "Choose a Coding agent by name or id for this session only. Refresh tools/list afterwards.",
    inputSchema: { type: "object", properties: { coder: { type: "string" } }, required: ["coder"] } },
];

function chooseCoder(coders, client, inUse) {
  const words = (name) => String(name ?? "").toLowerCase().split(/[^a-z0-9]+/).filter((s) => s && !["code", "cli", "mcp", "client"].includes(s));
  const tokens = words(client);
  const matches = coders.filter((c) => words(c.name).some((word) => tokens.includes(word)));
  const pool = matches.length ? matches : coders;
  return pool.find((c) => !inUse.has(c.id)) ?? pool[0];
}

// `call(target, workspaceId, kind, payload)` sends a request to the page that serves the workspace and resolves with its
// answer. `version`: the app's version, shown to agents.
export function createConnector({ tokensFile, port: preferredPort, version, call }) {
  const served = new Map();
  const sessions = new Map();
  let tokens = null;
  let server = null;
  let port = null;

  const loadTokens = async () => {
    if (tokens) return tokens;
    tokens = await fs.readFile(tokensFile, "utf8").then((text) => JSON.parse(text), () => ({}));
    return tokens;
  };
  const tokenFor = async (workspaceId) => {
    const all = await loadTokens();
    if (typeof all[workspaceId] !== "string") {
      all[workspaceId] = randomBytes(24).toString("base64url");
      await fs.mkdir(path.dirname(tokensFile), { recursive: true });
      await fs.writeFile(tokensFile, JSON.stringify(all), { mode: 0o600 });
    }
    return all[workspaceId];
  };

  const listen = (at) => new Promise((resolve, reject) => {
    const s = http.createServer((request, response) => void handle(request, response));
    s.once("error", reject);
    s.listen(at, "127.0.0.1", () => resolve(s));
  });
  async function start() {
    if (server) return;
    // The same port each run, so an agent's saved address keeps working; another one when it is taken.
    server = await listen(preferredPort).catch(() => listen(0));
    port = server.address().port;
  }

  const sameToken = (given, wanted) => {
    const a = Buffer.from(given ?? "");
    const b = Buffer.from(wanted);
    return a.length === b.length && timingSafeEqual(a, b);
  };

  const send = (response, status, body) => {
    if (body === undefined) return void response.writeHead(status).end();
    response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
  };
  const rpcError = (id, code, message) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

  // A session's stream of server messages, so agents refetch tools when a Coder starts, stops or changes permissions.
  function openStream(session, response) {
    session.stream?.end();
    response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
    response.write(": open\n\n");
    session.stream = response;
    response.on("close", () => { if (session.stream === response) session.stream = null; });
  }
  function toolsChanged(workspaceId) {
    const message = JSON.stringify({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
    for (const session of sessions.values())
      if (session.workspaceId === workspaceId) session.stream?.write(`event: message\ndata: ${message}\n\n`);
  }

  async function readBody(request) {
    let size = 0;
    const chunks = [];
    for await (const chunk of request) {
      size += chunk.length;
      if (size > maxBody) throw new Error("Too large.");
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  }

  async function handle(request, response) {
    // Only agents on this computer: a web page could reach the port, but browsers send an Origin and the page's host.
    const host = (request.headers.host ?? "").replace(/:\d+$/, "");
    if (!["127.0.0.1", "localhost"].includes(host) || request.headers.origin) return send(response, 403);
    const match = /^\/mcp\/([^/?]+)$/.exec((request.url ?? "").split("?")[0]);
    const workspaceId = match ? decodeURIComponent(match[1]) : null;
    const entry = workspaceId ? served.get(workspaceId) : undefined;
    const token = workspaceId ? (await loadTokens())[workspaceId] : undefined;
    const given = /^Bearer (.+)$/.exec(request.headers.authorization ?? "")?.[1];
    if (!token || !sameToken(given, token)) return send(response, 401);
    const sessionId = request.headers["mcp-session-id"];
    const session = sessions.get(sessionId);
    const now = Date.now();
    if (sessionId && (!session || session.workspaceId !== workspaceId || now - session.at > sessionIdleMs)) return send(response, 404);
    if (request.method === "DELETE" && session) {
      session.stream?.end();
      sessions.delete(sessionId);
      return send(response, 204);
    }
    if (request.method === "GET" && session) return openStream(session, response);
    if (request.method !== "POST") return send(response, 405);
    if (session) session.at = now;
    let message;
    try {
      message = await readBody(request);
    } catch {
      return send(response, 400, rpcError(null, -32700, "Not JSON."));
    }
    if (!message || typeof message !== "object" || Array.isArray(message) || message.jsonrpc !== "2.0")
      return send(response, 400, rpcError(null, -32600, "Not a JSON-RPC request."));
    // Notifications and answers to us need no answer.
    if (message.id === undefined || message.method === undefined) return send(response, 202);
    let current = session;
    if (message.method === "initialize") {
      const inUse = new Set();
      for (const [key, item] of sessions) {
        if (now - item.at > sessionIdleMs) sessions.delete(key);
        else if (item.workspaceId === workspaceId) inUse.add(item.coderId);
      }
      const coder = chooseCoder(entry?.coders ?? [], message.params?.clientInfo?.name, inUse);
      const id = randomBytes(24).toString("base64url");
      current = { workspaceId, coderId: coder?.id, at: now };
      sessions.set(id, current);
      response.setHeader("Mcp-Session-Id", id);
    }
    send(response, 200, await answer(workspaceId, entry, message, current));
  }

  async function answer(workspaceId, entry, { id, method, params }, session) {
    const coders = entry?.coders ?? [];
    const current = () => session?.coderId === undefined ? coders[0] : coders.find((c) => c.id === session.coderId);
    const roster = () => coders.map((c) => `${c.name} (${c.id})${current() === c ? " [current]" : ""}`).join("\n");
    const ok = (result) => ({ jsonrpc: "2.0", id, result });
    if (method === "ping") return ok({});
    if (method === "initialize") {
      const asked = params?.protocolVersion;
      return ok({
        protocolVersion: protocolVersions.includes(asked) ? asked : protocolVersions[0],
        capabilities: { tools: { listChanged: true } },
        serverInfo: { name: serverName, version },
        instructions: coders.length ? entry.instructions + "\nHosted Coders:\n" + roster() : entry?.instructions ?? "The workspace's coding agent bot isn't running in MakeWork right now.",
      });
    }
    if (method !== "tools/list" && method !== "tools/call") return rpcError(id, -32601, `Unknown method ${method}.`);
    if (!entry) {
      return method === "tools/list" ? ok({ tools: [] })
        : ok({ content: [{ type: "text", text: "The workspace's coding agent bot isn't running in MakeWork. Open MakeWork, and check the bot in Workspace settings > Bots." }], isError: true });
    }
    const reply = (text, isError = false) => ok({ content: [{ type: "text", text }], isError });
    if (method === "tools/call" && params?.name === "coders_list") return reply(roster() || "No hosted Coders.");
    if (method === "tools/call" && params?.name === "coder_select") {
      if (!session) return reply("Initialize first and send the Mcp-Session-Id header to select a Coder.", true);
      const wanted = String(params.arguments?.coder ?? "").trim().toLowerCase();
      const byId = coders.find((c) => String(c.id) === wanted);
      const found = byId ? [byId] : coders.filter((c) => c.name.toLowerCase() === wanted);
      if (found.length !== 1) return reply("Choose a unique Coder id from coders_list.", true);
      session.coderId = found[0].id;
      return reply(`Using ${found[0].name} (${found[0].id}) for this session. Refresh tools/list for its permissions.`);
    }
    if (session?.coderId !== undefined && !current()) {
      return method === "tools/list" ? ok({ tools: identityTools }) : reply("The selected Coder stopped. Use coders_list and coder_select.", true);
    }
    if (session && current()) session.coderId = current().id;
    const payload = { params: params ?? {}, coderId: current()?.id };
    let timer;
    try {
      const result = await Promise.race([
        call(entry.target, workspaceId, method === "tools/list" ? "list" : "call", payload),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("MakeWork took too long to answer.")), answerMs); }),
      ]);
      if (method === "tools/list" && coders.length) return ok({ ...result, tools: [...identityTools, ...result.tools] });
      return ok(result);
    } catch (e) {
      if (method === "tools/list") return rpcError(id, -32603, String(e?.message ?? e));
      return ok({ content: [{ type: "text", text: String(e?.message ?? e) }], isError: true });
    } finally {
      clearTimeout(timer);
    }
  }

  // The agent's settings in the folder (Claude Code and others read `.mcp.json`); other servers there are kept.
  async function writeConfig(folder, workspaceId, token) {
    const file = path.join(folder, ".mcp.json");
    const config = await fs.readFile(file, "utf8").then((text) => JSON.parse(text), () => ({}));
    const servers = config && typeof config.mcpServers === "object" && config.mcpServers ? config.mcpServers : {};
    servers[serverName] = { type: "http", url: `http://127.0.0.1:${port}/mcp/${encodeURIComponent(workspaceId)}`, headers: { Authorization: `Bearer ${token}` } };
    await fs.mkdir(folder, { recursive: true });
    await fs.writeFile(file, `${JSON.stringify({ ...config, mcpServers: servers }, null, 2)}\n`, { mode: 0o600 });
  }

  async function removeConfig(folder) {
    const file = path.join(folder, ".mcp.json");
    const config = await fs.readFile(file, "utf8").then((text) => JSON.parse(text), () => null);
    if (!config?.mcpServers?.[serverName]) return;
    delete config.mcpServers[serverName];
    if (Object.keys(config.mcpServers).length === 0) delete config.mcpServers;
    if (Object.keys(config).length === 0) await fs.rm(file, { force: true });
    else await fs.writeFile(file, `${JSON.stringify(config, null, 2)}\n`);
  }

  let pending = Promise.resolve();
  function enqueue(update) {
    const result = pending.then(update);
    pending = result.catch(() => {});
    return result;
  }

  return {
    // The page `target` serves the workspace through its bot; its folder gets the agent's settings.
    serve(target, workspaceId, folder, instructions, coders = []) {
      return enqueue(async () => {
        await start();
        served.set(workspaceId, { target, coders, instructions: String(instructions ?? "") });
        await writeConfig(folder, workspaceId, await tokenFor(workspaceId));
        toolsChanged(workspaceId);
      });
    },
    stop(target, workspaceId, folder) {
      return enqueue(async () => {
        if (served.get(workspaceId)?.target !== target) return;
        served.delete(workspaceId);
        toolsChanged(workspaceId);
        await removeConfig(folder);
      });
    },
    // A page gone (closed, reloaded): its workspaces aren't served until its bots start again.
    dropTarget(target) {
      for (const [workspaceId, entry] of served) if (entry.target === target) {
        served.delete(workspaceId);
        toolsChanged(workspaceId);
      }
    },
    close() {
      for (const session of sessions.values()) session.stream?.end();
      sessions.clear();
      server?.close();
      server = null;
    },
  };
}
