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
const terminalHeader = "x-makework-terminal";
const toolsChangedEvent = `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/tools/list_changed" })}\n\n`;
const identityTools = [
  { name: "coders_list", description: "List the Coding agents hosted here, their ids and the one serving this session.",
    annotations: { readOnlyHint: true }, inputSchema: { type: "object", properties: {} } },
  { name: "coder_select", description: "Choose a Coding agent by name or id for this session only. Refresh tools/list afterwards.",
    inputSchema: { type: "object", properties: { coder: { type: "string" } }, required: ["coder"] } },
];

// Whether a Coder limited to `categories` reaches nothing outside `limit`; none (or an empty list) is no limit.
const withinLimit = (categories, limit) => !limit?.length || (!!categories?.length && categories.every((c) => limit.includes(c)));

function chooseCoder(all, client, inUse) {
  const coders = all.filter((c) => !c.temporary);
  const words = (name) => String(name ?? "").toLowerCase().split(/[^a-z0-9]+/).filter((s) => s && !["code", "cli", "mcp", "client"].includes(s));
  const tokens = words(client);
  const matches = coders.filter((c) => words(c.name).some((word) => tokens.includes(word)));
  const pool = matches.length ? matches : coders;
  return pool.find((c) => !inUse.has(c.id)) ?? pool[0];
}

// `call(target, workspaceId, kind, payload)` sends a request to the page that serves the workspace and resolves with its
// answer. `version`: the app's version, shown to agents. `terminalOf(token)`: the MakeWork terminal whose
// MAKEWORK_TERMINAL is `token` ({ id, workspaceId, coderId }), or null; agents send it in a header (writeConfig).
export function createConnector({ tokensFile, port: preferredPort, version, call, terminalOf = () => null }) {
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

  // A session's stream of server messages, so agents refetch tools when the workspace or its Coders change.
  function openStream(session, response) {
    session.stream?.end();
    response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
    response.write(": open\n\n");
    session.stream = response;
    response.on("close", () => { if (session.stream === response) session.stream = null; });
  }
  function toolsChanged(workspaceId) {
    for (const session of sessions.values())
      if (session.workspaceId === workspaceId) session.stream?.write(toolsChangedEvent);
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
      const terminal = terminalIn(request, workspaceId);
      const coders = entry?.coders ?? [];
      const coder = coders.find((c) => c.id === terminal?.coderId) ?? chooseCoder(coders, message.params?.clientInfo?.name, inUse);
      const id = randomBytes(24).toString("base64url");
      current = { workspaceId, coderId: coder?.id, terminalId: terminal?.id, at: now };
      sessions.set(id, current);
      response.setHeader("Mcp-Session-Id", id);
    }
    // Clients without sessions still name their terminal on each request.
    const terminalId = current?.terminalId ?? terminalIn(request, workspaceId)?.id;
    send(response, 200, await answer(workspaceId, entry, message, current, terminalId));
  }

  // Unset, the header arrives empty or as the unexpanded variable; either way no terminal matches.
  function terminalIn(request, workspaceId) {
    const token = String(request.headers[terminalHeader] ?? "");
    const terminal = /^[\w-]{16,}$/.test(token) ? terminalOf(token) : null;
    return terminal?.workspaceId === workspaceId ? terminal : null;
  }

  async function answer(workspaceId, entry, { id, method, params }, session, terminalId) {
    const coders = entry?.coders ?? [];
    const current = () => session?.coderId === undefined ? coders.find((c) => !c.temporary) : coders.find((c) => c.id === session.coderId);
    const roster = () => coders.filter((c) => !c.temporary || current() === c)
      .map((c) => `${c.name} (${c.id})${current() === c ? " [current]" : ""}`).join("\n");
    // Kept on the session, so a limited Coder that stopped doesn't leave its agent free to pick any other.
    if (session && current()) session.limit = current().categories;
    const ok = (result) => ({ jsonrpc: "2.0", id, result });
    if (method === "ping") return ok({});
    if (method === "initialize") {
      const asked = params?.protocolVersion;
      return ok({
        protocolVersion: protocolVersions.includes(asked) ? asked : protocolVersions[0],
        capabilities: { tools: { listChanged: true } },
        serverInfo: { name: serverName, version },
        instructions: coders.length ? (current()?.instructions ?? entry.instructions) + "\nHosted Coders:\n" + roster() : entry?.instructions ?? "The workspace's coding agent bot isn't running in MakeWork right now.",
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
      if (!withinLimit(found[0].categories, session.limit))
        return reply(`${found[0].name} reaches categories this session's Coder is limited from. The member can switch it on the terminal in MakeWork.`, true);
      session.coderId = found[0].id;
      return reply(`Using ${found[0].name} (${found[0].id}) for this session. Refresh tools/list for its permissions.`);
    }
    if (coders.length && session?.coderId !== undefined && !current()) {
      return method === "tools/list" ? ok({ tools: identityTools }) : reply("The selected Coder stopped. Use coders_list and coder_select.", true);
    }
    if (session && current()) session.coderId = current().id;
    const payload = { params: params ?? {}, coderId: current()?.id, terminalId };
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

  // The agents' settings in the folder, other servers in them kept: `.mcp.json` (Claude Code, Copilot CLI),
  // `opencode.json` (OpenCode) and `.codex/config.toml` (Codex, in projects it trusts). Each passes the terminal's
  // MAKEWORK_TERMINAL in a header, in its own way of naming a variable.
  const url = (workspaceId) => `http://127.0.0.1:${port}/mcp/${encodeURIComponent(workspaceId)}`;
  const jsonConfigs = [
    { file: ".mcp.json", key: "mcpServers", entry: (address, token) => ({ type: "http", url: address, headers: { Authorization: `Bearer ${token}`, [terminalHeader]: "${MAKEWORK_TERMINAL:-}" } }) },
    { file: "opencode.json", key: "mcp", entry: (address, token) => ({ type: "remote", url: address, enabled: true, headers: { Authorization: `Bearer ${token}`, [terminalHeader]: "{env:MAKEWORK_TERMINAL}" } }) },
  ];
  const codexFile = path.join(".codex", "config.toml");
  const codexMark = "# Written by MakeWork for its workspace connector.";
  const codexConfig = (address, token) => [codexMark, `[mcp_servers.${serverName}]`, `url = ${JSON.stringify(address)}`,
    `http_headers = { Authorization = ${JSON.stringify(`Bearer ${token}`)} }`, `env_http_headers = { "${terminalHeader}" = "MAKEWORK_TERMINAL" }`, ""].join("\n");
  const readJson = (file) => fs.readFile(file, "utf8").then((text) => JSON.parse(text), () => null);

  async function writeConfig(folder, workspaceId, token) {
    await fs.mkdir(folder, { recursive: true });
    for (const { file, key, entry } of jsonConfigs) {
      const config = (await readJson(path.join(folder, file))) ?? {};
      const servers = config && typeof config[key] === "object" && config[key] ? config[key] : {};
      servers[serverName] = entry(url(workspaceId), token);
      await fs.writeFile(path.join(folder, file), `${JSON.stringify({ ...config, [key]: servers }, null, 2)}\n`, { mode: 0o600 });
    }
    // A Codex config of the member's own is left alone.
    const codex = path.join(folder, codexFile);
    const existing = await fs.readFile(codex, "utf8").catch(() => null);
    if (existing === null || existing.startsWith(codexMark)) {
      await fs.mkdir(path.dirname(codex), { recursive: true });
      await fs.writeFile(codex, codexConfig(url(workspaceId), token), { mode: 0o600 });
    }
  }

  async function removeConfig(folder) {
    for (const { file, key } of jsonConfigs) {
      const config = await readJson(path.join(folder, file));
      if (!config?.[key]?.[serverName]) continue;
      delete config[key][serverName];
      if (Object.keys(config[key]).length === 0) delete config[key];
      if (Object.keys(config).length === 0) await fs.rm(path.join(folder, file), { force: true });
      else await fs.writeFile(path.join(folder, file), `${JSON.stringify(config, null, 2)}\n`);
    }
    const codex = path.join(folder, codexFile);
    if ((await fs.readFile(codex, "utf8").catch(() => "")).startsWith(codexMark)) await fs.rm(codex, { force: true });
  }

  let pending = Promise.resolve();
  function enqueue(update) {
    const result = pending.then(update);
    pending = result.catch(() => {});
    return result;
  }

  return {
    // For the workspace's terminals: agents told about the server on their command line (a Codex sub agent, in a
    // folder Codex may not trust) find it with these.
    async terminalEnv(workspaceId) {
      if (!port) return {};
      return { MAKEWORK_MCP_URL: url(workspaceId), MAKEWORK_MCP_TOKEN: await tokenFor(workspaceId) };
    },
    // The page `target` serves the workspace through its bot; its folder gets the agent's settings.
    serve(target, workspaceId, folder, instructions, coders = []) {
      return enqueue(async () => {
        await start();
        served.set(workspaceId, { target, coders, instructions: String(instructions ?? "") });
        await writeConfig(folder, workspaceId, await tokenFor(workspaceId));
        toolsChanged(workspaceId);
      });
    },
    refresh(target, workspaceId, instructions, byCoder = {}) {
      return enqueue(() => {
        const entry = served.get(workspaceId);
        if (!entry || entry.target !== target) return;
        entry.instructions = String(instructions ?? "");
        entry.coders = entry.coders.map((c) => (typeof byCoder[c.id] === "string" ? { ...c, instructions: byCoder[c.id] } : c));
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
    // Open sessions of a terminal's agent go on as another Coder; its later ones start as it (terminalOf).
    useCoder(target, workspaceId, terminalId, coderId) {
      const entry = served.get(workspaceId);
      if (entry?.target !== target || !entry.coders.some((c) => c.id === coderId && !c.temporary)) throw new Error("This Coder isn't running here.");
      for (const session of sessions.values()) {
        if (session.workspaceId !== workspaceId || session.terminalId !== terminalId) continue;
        session.coderId = coderId;
        session.stream?.write(toolsChangedEvent);
      }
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
