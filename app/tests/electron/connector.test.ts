// The workspace connector's MCP server (electron/connector.js): it answers agents that bring the workspace's token,
// passes tool requests to the page serving the workspace, and keeps its entry in the folder's `.mcp.json`.
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createConnector } from "../../electron/connector.js";

const dirs: string[] = [];
const connectors: { close(): void }[] = [];
afterEach(() => {
  connectors.splice(0).forEach((c) => c.close());
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

function setUp() {
  const dir = mkdtempSync(path.join(os.tmpdir(), "mw-connector-"));
  dirs.push(dir);
  const calls: unknown[][] = [];
  const connector = createConnector({
    tokensFile: path.join(dir, "tokens.json"), port: 0, version: "test",
    call: async (target: object, workspaceId: string, kind: string, payload: unknown) => {
      calls.push([target, workspaceId, kind, payload]);
      return kind === "list" ? { tools: [{ name: "list_tasks" }] } : { content: [{ type: "text", text: "done" }] };
    },
  });
  connectors.push(connector);
  const folder = path.join(dir, "Studio");
  const config = () => JSON.parse(readFileSync(path.join(folder, ".mcp.json"), "utf8"));
  const post = (body: unknown, token = config().mcpServers.makework.headers.Authorization) =>
    fetch(config().mcpServers.makework.url, { method: "POST", headers: { "Content-Type": "application/json", Authorization: token }, body: JSON.stringify(body) });
  return { connector, folder, calls, config, post };
}

describe("workspace connector", () => {
  it("refreshes instructions and notifies an open session when the workspace changes", async () => {
    const { connector, folder, config, post } = setUp();
    const page = {};
    await connector.serve(page, "w1", folder, "Channels: none");
    const initialize = () => post({ jsonrpc: "2.0", id: 1, method: "initialize" });
    const session = (await initialize()).headers.get("mcp-session-id")!;
    const { url, headers } = config().mcpServers.makework;
    const stream = await fetch(url, { headers: { ...headers, "Mcp-Session-Id": session } });
    const reader = stream.body!.getReader();
    try {
      await reader.read();
      await connector.refresh({}, "w1", "Wrong page");
      expect((await (await initialize()).json()).result.instructions).toBe("Channels: none");
      await connector.refresh(page, "w1", "Channels: links (bookmarks)");
      expect(new TextDecoder().decode((await reader.read()).value)).toContain("notifications/tools/list_changed");
      expect((await (await initialize()).json()).result.instructions).toBe("Channels: links (bookmarks)");
    } finally {
      await reader.cancel();
    }
  });

  it("answers agents with the workspace's token and passes tool calls to its page", async () => {
    const { connector, folder, calls, post } = setUp();
    const page = {};
    await connector.serve(page, "w1", folder, "Work in Studio.");

    const init = await (await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } })).json();
    expect(init.result).toMatchObject({ protocolVersion: "2025-06-18", serverInfo: { name: "makework" }, instructions: "Work in Studio." });
    expect((await post({ jsonrpc: "2.0", method: "notifications/initialized" })).status).toBe(202);

    const list = await (await post({ jsonrpc: "2.0", id: 2, method: "tools/list" })).json();
    expect(list.result.tools).toEqual([{ name: "list_tasks" }]);
    const call = await (await post({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "list_tasks", arguments: {} } })).json();
    expect(call.result.content[0].text).toBe("done");
    expect(calls.map((c) => [c[0], c[1], c[2]])).toEqual([[page, "w1", "list"], [page, "w1", "call"]]);

    expect((await post({ jsonrpc: "2.0", id: 4, method: "tools/list" }, "Bearer wrong")).status).toBe(401);
  });

  it("keeps other servers in .mcp.json and takes only its own entry away when stopped", async () => {
    const { connector, folder, config } = setUp();
    const page = {};
    await connector.serve(page, "w1", folder, "");
    writeFileSync(path.join(folder, ".mcp.json"), JSON.stringify({ mcpServers: { ...config().mcpServers, other: { command: "x" } } }));
    await connector.serve(page, "w1", folder, "");
    expect(Object.keys(config().mcpServers).sort()).toEqual(["makework", "other"]);
    await connector.stop(page, "w1", folder);
    expect(config().mcpServers).toEqual({ other: { command: "x" } });
  });

  it("removes .mcp.json it made alone, and tells agents when no bot serves the workspace", async () => {
    const { connector, folder, post, config } = setUp();
    const page = {};
    await connector.serve(page, "w1", folder, "");
    const saved = config();
    connector.dropTarget(page);
    const answer = await (await post({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "x" } })).json();
    expect(answer.result.isError).toBe(true);
    await connector.serve(page, "w1", folder, "");
    expect(config().mcpServers.makework.headers).toEqual(saved.mcpServers.makework.headers);
    await connector.stop(page, "w1", folder);
    expect(existsSync(path.join(folder, ".mcp.json"))).toBe(false);
  });
});

it("lets the agent of a limited Coder pick only Coders within its limit", async () => {
  const { connector, folder, config } = setUp();
  const page = {};
  const limited = { id: 2, name: "Codex", categories: [10, 11] };
  const others = [{ id: 1, name: "Claude", categories: [] }, { id: 3, name: "Rover", categories: [11] }, { id: 4, name: "Scout", categories: [11, 12] }];
  await connector.serve(page, "w1", folder, "", [...others, limited]);
  const { url, headers } = config().mcpServers.makework;
  const request = (method: string, params: object, session?: string) => fetch(url, {
    method: "POST", headers: { ...headers, ...(session ? { "Mcp-Session-Id": session } : {}) },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const session = (await request("initialize", { clientInfo: { name: "codex" } })).headers.get("Mcp-Session-Id")!;
  const select = async (coder: string) =>
    !(await (await request("tools/call", { name: "coder_select", arguments: { coder } }, session)).json()).result.isError;
  expect(await select("Claude")).toBe(false);
  expect(await select("Scout")).toBe(false);
  // Its Coder stopping doesn't lift the limit.
  await connector.serve(page, "w1", folder, "", others);
  expect(await select("Claude")).toBe(false);
  expect(await select("Rover")).toBe(true);
});

it("keeps Codex and Claude on separate Coders and switches only the requesting session", async () => {
  const { connector, folder, calls, config } = setUp();
  const page = {};
  const coders = [{ id: 1, name: "Claude" }, { id: 2, name: "Codex" }];
  await Promise.all([
    connector.serve(page, "w1", folder, "Work in Studio.", [coders[0]]),
    connector.serve(page, "w1", folder, "Work in Studio.", coders),
  ]);
  const { url, headers } = config().mcpServers.makework;
  const request = (method: string, params: object, session?: string) => fetch(url, {
    method: "POST", headers: { ...headers, ...(session ? { "Mcp-Session-Id": session } : {}) },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const init = async (name: string) => (await request("initialize", { clientInfo: { name } })).headers.get("Mcp-Session-Id")!;
  const [codex, claude] = await Promise.all([init("codex_cli_rs"), init("claude-code")]);
  expect(codex).toBeTruthy();
  expect(codex).not.toBe(claude);
  const tool = async (session: string | undefined, name: string, coder?: string) =>
    (await (await request("tools/call", { name, arguments: { coder } }, session)).json()).result;
  expect((await tool(codex, "coders_list")).content[0].text).toContain("Codex (2) [current]");
  await Promise.all([tool(codex, "workspace_info"), tool(claude, "workspace_info")]);
  expect(calls.map((c) => (c[3] as { coderId: number }).coderId).sort()).toEqual([1, 2]);
  expect((await tool(undefined, "coder_select", "2")).isError).toBe(true);
  expect((await tool(claude, "coder_select", "missing")).isError).toBe(true);
  await tool(codex, "coder_select", "Claude");
  expect((await tool(codex, "coders_list")).content[0].text).toContain("Claude (1) [current]");
  await tool(codex, "coder_select", "2");
  expect((await tool(claude, "coders_list")).content[0].text).toContain("Claude (1) [current]");
  await connector.refresh(page, "w1", "Work in Studio.", { 2: "Only Art." });
  const guide = async (name: string) => (await (await request("initialize", { clientInfo: { name } })).json()).result.instructions;
  expect(await guide("codex")).toMatch(/^Only Art\./);
  expect(await guide("claude")).toMatch(/^Work in Studio\./);
  await connector.serve(page, "w1", folder, "", [coders[0]]);
  expect((await tool(codex, "workspace_info")).isError).toBe(true);
  expect((await tool(claude, "workspace_info")).isError).toBeFalsy();
  await fetch(url, { method: "DELETE", headers: { ...headers, "Mcp-Session-Id": claude } });
  expect((await request("tools/list", {}, claude)).status).toBe(404);
});

it("binds a session to the terminal its agent runs in, and to that terminal's Coder", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "mw-connector-"));
  dirs.push(dir);
  const calls: { coderId?: number; terminalId?: number }[] = [];
  const terminals: Record<string, { id: number; workspaceId: string; coderId?: number }> = {
    "parent-terminal-token-1": { id: 7, workspaceId: "w1" },
    "sub-agent-terminal-token": { id: 8, workspaceId: "w1", coderId: 3 },
  };
  const connector = createConnector({
    tokensFile: path.join(dir, "tokens.json"), port: 0, version: "test",
    terminalOf: (token: string) => terminals[token] ?? null,
    call: async (_target: object, _workspaceId: string, _kind: string, payload: unknown) => {
      calls.push(payload as { coderId?: number; terminalId?: number });
      return { content: [{ type: "text", text: "done" }] };
    },
  });
  connectors.push(connector);
  const folder = path.join(dir, "Studio");
  const page = {};
  await connector.serve(page, "w1", folder, "", [{ id: 1, name: "Claude" }, { id: 3, name: "Claude Visuals", temporary: true }]);
  const mcp = JSON.parse(readFileSync(path.join(folder, ".mcp.json"), "utf8")).mcpServers.makework;
  expect(mcp.headers["x-makework-terminal"]).toBe("${MAKEWORK_TERMINAL:-}");
  expect(JSON.parse(readFileSync(path.join(folder, "opencode.json"), "utf8")).mcp.makework.url).toBe(mcp.url);
  expect(readFileSync(path.join(folder, ".codex", "config.toml"), "utf8")).toContain("env_http_headers");

  const start = async (terminal: string) => {
    const headers = { "Content-Type": "application/json", Authorization: mcp.headers.Authorization, "x-makework-terminal": terminal };
    const init = await fetch(mcp.url, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { clientInfo: { name: "claude-code" } } }) });
    const session = init.headers.get("mcp-session-id")!;
    await fetch(mcp.url, { method: "POST", headers: { ...headers, "Mcp-Session-Id": session }, body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "x" } }) });
  };
  await start("parent-terminal-token-1");
  await start("sub-agent-terminal-token");
  await start("${MAKEWORK_TERMINAL:-}");
  expect(calls.map((c) => [c.coderId, c.terminalId])).toEqual([[1, 7], [3, 8], [1, undefined]]);

  await connector.serve(page, "w1", folder, "", [{ id: 1, name: "Claude" }, { id: 2, name: "Codex" }, { id: 3, name: "Claude Visuals", temporary: true }]);
  const headers = { "Content-Type": "application/json", Authorization: mcp.headers.Authorization, "x-makework-terminal": "parent-terminal-token-1" };
  const open = await fetch(mcp.url, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }) });
  const session = open.headers.get("mcp-session-id")!;
  connector.useCoder(page, "w1", 7, 2);
  await fetch(mcp.url, { method: "POST", headers: { ...headers, "Mcp-Session-Id": session }, body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "x" } }) });
  expect(calls.at(-1)).toMatchObject({ coderId: 2, terminalId: 7 });
  expect(() => connector.useCoder(page, "w1", 7, 3)).toThrow(/isn't running/);
  expect(() => connector.useCoder({}, "w1", 7, 1)).toThrow(/isn't running/);

  await connector.stop(page, "w1", folder);
  expect(existsSync(path.join(folder, ".codex", "config.toml"))).toBe(false);
  expect(existsSync(path.join(folder, "opencode.json"))).toBe(false);
});

it("passes an agent without a Coder on to the page, and gives its session the Coder that starts later", async () => {
  const { connector, folder, calls, config } = setUp();
  const page = {};
  await connector.serve(page, "w1", folder, "No Coder yet.", []);
  const { url, headers } = config().mcpServers.makework;
  const request = (method: string, session?: string) => fetch(url, {
    method: "POST", headers: { ...headers, ...(session ? { "Mcp-Session-Id": session } : {}) }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { name: "coder_request" } }),
  });
  const session = (await request("initialize")).headers.get("Mcp-Session-Id")!;
  const listed = async () => { await request("tools/list", session); return (calls.at(-1)![3] as { coderId?: number }).coderId; };
  expect(await listed()).toBeUndefined();
  await connector.serve(page, "w1", folder, "", [{ id: 4, name: "Claude" }]);
  expect(await listed()).toBe(4);
  await connector.serve(page, "w1", folder, "No Coder yet.", []);
  expect(await listed()).toBeUndefined();
});
