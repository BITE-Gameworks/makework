#!/usr/bin/env node
// What coding agents pay to work through the workspace connector, to compare before and after a change.
//
//   node scripts/agent-cost.mjs tools <workspace folder> [--save base.json] [--compare base.json]
//     Asks the running connector (MakeWork open, a Coding agent bot served) for its instructions and tool list, as
//     an agent gets them at the start of every session, and estimates their tokens, largest tools first.
//   node scripts/agent-cost.mjs session <log.jsonl>...
//     Sums the tokens of finished agent sessions from their logs: Claude Code (~/.claude/projects/<folder>/*.jsonl)
//     or Codex (~/.codex/sessions/**/rollout-*.jsonl), with how often and how much the connector's tools answered.
//
// Tokens are estimated at four characters each; the tool list is sent as JSON, so that is what is measured.
import fs from "node:fs";
import path from "node:path";

const tokens = (text) => Math.round(String(text).length / 4);
const k = (n) => (n >= 10_000 ? `${(n / 1000).toFixed(1)}k` : String(n));

async function rpc(server, body, session) {
  const headers = { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...server.headers };
  if (session) headers["Mcp-Session-Id"] = session;
  const response = await fetch(server.url, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", ...body }) });
  if (!response.ok) throw new Error(`The connector answered ${response.status}. Is MakeWork open with a Coding agent bot?`);
  return { json: await response.json(), session: response.headers.get("mcp-session-id") ?? session };
}

async function tools(folder, options) {
  const config = JSON.parse(fs.readFileSync(path.join(folder, ".mcp.json"), "utf8"));
  const server = config.mcpServers?.makework;
  if (!server) throw new Error(`No makework server in ${folder}/.mcp.json.`);
  const init = await rpc(server, { id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", clientInfo: { name: "agent-cost" } } });
  const list = await rpc(server, { id: 2, method: "tools/list" }, init.session);
  const instructions = init.json.result?.instructions ?? "";
  const toolList = list.json.result?.tools ?? [];
  const sizes = toolList.map((tool) => ({ name: tool.name, tokens: tokens(JSON.stringify(tool)) })).sort((a, b) => b.tokens - a.tokens);
  const result = { instructions: tokens(instructions), tools: sizes.length, toolTokens: sizes.reduce((sum, t) => sum + t.tokens, 0), sizes };
  result.total = result.instructions + result.toolTokens;

  console.log(`Instructions: ${k(result.instructions)} tokens`);
  console.log(`Tools: ${result.tools}, ${k(result.toolTokens)} tokens`);
  console.log(`Every session starts with: ${k(result.total)} tokens\n`);
  console.log("Largest tools:");
  for (const t of sizes.slice(0, 15)) console.log(`  ${String(t.tokens).padStart(5)}  ${t.name}`);

  if (options.compare) {
    const base = JSON.parse(fs.readFileSync(options.compare, "utf8"));
    const diff = (now, then) => `${k(then)} -> ${k(now)} (${now - then >= 0 ? "+" : ""}${now - then})`;
    console.log(`\nCompared with ${options.compare}:`);
    console.log(`  Instructions  ${diff(result.instructions, base.instructions)}`);
    console.log(`  Tools         ${diff(result.toolTokens, base.toolTokens)}, ${base.tools} -> ${result.tools} tools`);
    console.log(`  Session start ${diff(result.total, base.total)}`);
    const before = new Map(base.sizes.map((t) => [t.name, t.tokens]));
    const now = new Map(sizes.map((t) => [t.name, t.tokens]));
    for (const t of sizes) if (!before.has(t.name)) console.log(`  + ${t.name} (${t.tokens})`);
    for (const t of base.sizes) if (!now.has(t.name)) console.log(`  - ${t.name} (${t.tokens})`);
  }
  if (options.save) {
    fs.writeFileSync(options.save, `${JSON.stringify(result, null, 2)}\n`);
    console.log(`\nSaved to ${options.save}.`);
  }
}

const isConnectorTool = (name) => /^mcp__makework__|^makework[.:_]/.test(String(name));

// Claude Code writes a line per content block; blocks of one message share its id and usage.
function claudeSession(lines) {
  const seen = new Set();
  const sum = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0, turns: 0, calls: new Map(), resultTokens: 0 };
  const connectorCalls = new Set();
  for (const entry of lines) {
    const message = entry.message;
    if (!message) continue;
    if (message.role === "assistant" && message.usage && !seen.has(message.id)) {
      seen.add(message.id);
      sum.turns++;
      sum.input += message.usage.input_tokens ?? 0;
      sum.cacheWrite += message.usage.cache_creation_input_tokens ?? 0;
      sum.cacheRead += message.usage.cache_read_input_tokens ?? 0;
      sum.output += message.usage.output_tokens ?? 0;
    }
    for (const block of Array.isArray(message.content) ? message.content : []) {
      if (block.type === "tool_use" && isConnectorTool(block.name)) {
        connectorCalls.add(block.id);
        const name = block.name.replace(/^mcp__makework__/, "");
        sum.calls.set(name, (sum.calls.get(name) ?? 0) + 1);
      }
      if (block.type === "tool_result" && connectorCalls.has(block.tool_use_id)) sum.resultTokens += tokens(JSON.stringify(block.content ?? ""));
    }
  }
  return sum;
}

// Codex logs running totals; the last one is the session's.
function codexSession(lines) {
  const sum = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0, turns: 0, calls: new Map(), resultTokens: 0 };
  for (const entry of lines) {
    const info = entry.payload?.info?.total_token_usage ?? entry.payload?.total_token_usage;
    if (info) {
      sum.cacheRead = info.cached_input_tokens ?? 0;
      sum.input = (info.input_tokens ?? 0) - sum.cacheRead;
      sum.output = info.output_tokens ?? 0;
    }
    const payload = entry.payload ?? {};
    if (payload.type === "function_call" || payload.type === "mcp_tool_call") {
      const name = String(payload.name ?? payload.tool ?? "");
      if (isConnectorTool(name) || payload.server === "makework") {
        const short = name.replace(/^(mcp__)?makework(__|[.:_])/, "");
        sum.calls.set(short, (sum.calls.get(short) ?? 0) + 1);
      }
    }
    if (payload.type === "user_message" || payload.type === "agent_message") sum.turns++;
  }
  return sum;
}

function sessions(files) {
  for (const file of files) {
    const lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean).flatMap((line) => {
      try { return [JSON.parse(line)]; } catch { return []; }
    });
    const codex = lines.some((l) => l.type === "session_meta" || l.payload?.type === "token_count");
    const sum = codex ? codexSession(lines) : claudeSession(lines);
    const calls = [...sum.calls.values()].reduce((a, b) => a + b, 0);
    console.log(`${path.basename(file)} (${codex ? "Codex" : "Claude Code"})`);
    console.log(`  Input ${k(sum.input)}, cache written ${k(sum.cacheWrite)}, cache read ${k(sum.cacheRead)}, output ${k(sum.output)}`);
    console.log(`  All input: ${k(sum.input + sum.cacheWrite + sum.cacheRead)} tokens over ${sum.turns} turns`);
    console.log(`  Connector calls: ${calls}${sum.resultTokens ? `, their answers about ${k(sum.resultTokens)} tokens` : ""}`);
    for (const [name, count] of [...sum.calls].sort((a, b) => b[1] - a[1])) console.log(`    ${String(count).padStart(4)}  ${name}`);
  }
}

const [mode, ...rest] = process.argv.slice(2);
const flag = (name) => { const i = rest.indexOf(name); return i >= 0 ? rest.splice(i, 2)[1] : undefined; };
try {
  if (mode === "tools" && rest.length) {
    const options = { save: flag("--save"), compare: flag("--compare") };
    await tools(rest[0], options);
  } else if (mode === "session" && rest.length) {
    sessions(rest);
  } else {
    console.log("Usage:\n  node scripts/agent-cost.mjs tools <workspace folder> [--save base.json] [--compare base.json]\n  node scripts/agent-cost.mjs session <log.jsonl>...");
    process.exitCode = 1;
  }
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}
