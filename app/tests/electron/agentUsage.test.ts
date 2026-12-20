// Tokens agents spent, read from their logs (electron/agentUsage.js): each terminal gets its own log, read on from
// where it stopped.
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { claudeProjectDir, createAgentUsage } from "../../electron/agentUsage.js";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const usageLine = (id: string, input: number, output: number) =>
  `${JSON.stringify({ message: { id, role: "assistant", usage: { input_tokens: input, cache_read_input_tokens: 100, output_tokens: output } } })}\n`;

it("gives each Claude Code terminal its own log and counts each message once", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "mw-usage-"));
  dirs.push(home);
  const cwd = "/work/Studio (2)";
  const dir = claudeProjectDir(cwd, home);
  expect(path.basename(dir)).toBe("-work-Studio--2-");
  mkdirSync(dir, { recursive: true });
  const since = Date.now() - 1000;
  writeFileSync(path.join(dir, "a.jsonl"), usageLine("m1", 10, 5) + usageLine("m1", 10, 5));
  await new Promise((resolve) => setTimeout(resolve, 20));
  writeFileSync(path.join(dir, "b.jsonl"), usageLine("m2", 1, 1));

  const usage = createAgentUsage({ home });
  const first = await usage.usage([{ id: 1, agent: "claude", cwd, since }, { id: 2, agent: "claude", cwd, since: since + 1 }]);
  expect(first[1]).toEqual({ input: 10, cacheWrite: 0, cacheRead: 100, output: 5, session: "a" });
  expect(first[2]).toEqual({ input: 1, cacheWrite: 0, cacheRead: 100, output: 1, session: "b" });

  appendFileSync(path.join(dir, "a.jsonl"), usageLine("m3", 20, 2));
  expect((await usage.usage([{ id: 1, agent: "claude", cwd, since }]))[1]).toEqual({ input: 30, cacheWrite: 0, cacheRead: 200, output: 7, session: "a" });

  // Its own subagents' logs count with it.
  mkdirSync(path.join(dir, "a", "subagents"), { recursive: true });
  writeFileSync(path.join(dir, "a", "subagents", "agent-x.jsonl"), usageLine("s1", 4, 1));
  expect((await usage.usage([{ id: 1, agent: "claude", cwd, since }]))[1]).toMatchObject({ input: 34, output: 8 });

  // A session MakeWork knows is read as given, even started before the terminal's agent.
  const fresh = createAgentUsage({ home });
  expect((await fresh.usage([{ id: 3, agent: "claude", cwd, since: Date.now() + 60_000, session: "b" }]))[3].session).toBe("b");
});

it("reads Copilot's usage records", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "mw-usage-"));
  dirs.push(home);
  const dir = path.join(home, ".copilot", "session-state", "s1");
  mkdirSync(dir, { recursive: true });
  const record = (input: number, read: number, write: number, output: number) =>
    `${JSON.stringify({ type: "session.usage_record", data: { usage: { inputTokens: input, cacheReadTokens: read, cacheWriteTokens: write, outputTokens: output } } })}\n`;
  writeFileSync(path.join(dir, "events.jsonl"), `${JSON.stringify({ type: "session.start", data: { context: { cwd: "/w" } } })}\n${record(100, 0, 90, 5)}${record(120, 100, 0, 7)}`);
  const answer = await createAgentUsage({ home }).usage([{ id: 1, agent: "copilot", cwd: "/w", since: Date.now() - 1000 }]);
  expect(answer[1]).toEqual({ input: 30, cacheWrite: 90, cacheRead: 100, output: 12, session: "s1" });
});

it("counts a Codex session's subagents with it and never gives one to a terminal", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "mw-usage-"));
  dirs.push(home);
  const d = new Date();
  const dir = path.join(home, ".codex", "sessions", String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0"));
  mkdirSync(dir, { recursive: true });
  const parent = "01a292a5-9ecf-7471-a5ff-74d739004b99";
  const child = "01a292a5-0000-7471-a5ff-74d739004b99";
  const meta = (extra: object) => `${JSON.stringify({ type: "session_meta", payload: { cwd: "/w", base_instructions: "x".repeat(70_000), ...extra } })}\n`;
  const totals = (input: number, cached: number, output: number) =>
    `${JSON.stringify({ payload: { type: "token_count", info: { total_token_usage: { input_tokens: input, cached_input_tokens: cached, output_tokens: output } } } })}\n`;
  writeFileSync(path.join(dir, `rollout-a-${parent}.jsonl`), meta({}) + totals(100, 60, 10));
  await new Promise((resolve) => setTimeout(resolve, 20));
  writeFileSync(path.join(dir, `rollout-b-${child}.jsonl`), meta({ parent_thread_id: parent }) + totals(50, 20, 5));

  const answer = await createAgentUsage({ home }).usage([{ id: 1, agent: "codex", cwd: "/w", since: Date.now() - 1000 }, { id: 2, agent: "codex", cwd: "/w", since: Date.now() - 500 }]);
  expect(answer[1]).toEqual({ input: 70, cacheWrite: 0, cacheRead: 80, output: 15, session: parent });
  expect(answer[2]).toBeUndefined();
});
