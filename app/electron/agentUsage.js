// Tokens coding agents spent, read from their own records: Claude Code (~/.claude/projects/<folder>/<session>.jsonl,
// a usage per message), Codex (~/.codex/sessions/<y>/<m>/<d>/rollout-*-<session>.jsonl, running totals), Copilot
// (~/.copilot/session-state/<session>/events.jsonl, a usage record per call) and OpenCode (its SQLite database, totals
// per session). Agents' own subagents count with them: Claude Code's in <session>/subagents/, Codex's in rollouts whose
// first line names their parent, Copilot's in the same events (marked "sub-agent"), OpenCode's child sessions. A terminal whose session MakeWork knows (it started or resumed the agent with that id, or matched it
// before) reads that one; otherwise it takes the session begun in its folder after its agent started, or, when none
// was (a resumed session), the latest written that no other terminal took. Files are read from where the last read
// stopped. No Electron imports, so tests and scripts/agent-cost.mjs can use it.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export const usageAgents = ["claude", "codex", "copilot", "opencode"];
const empty = () => ({ input: 0, cacheWrite: 0, cacheRead: 0, output: 0 });
const startSlackMs = 5000;

// Claude Code names a project's folder after its path, every other character a dash.
export const claudeProjectDir = (cwd, home = os.homedir()) => path.join(home, ".claude", "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));

// Adds what one log line says to `state` ({ sums, seen }): Claude Code repeats a message's usage for each of its
// blocks, so a message counts once by its id; Codex's running totals replace the sums; Copilot's records add up.
export function addLine(state, entry) {
  const message = entry?.message;
  if (message?.role === "assistant" && message.usage && !state.seen.has(message.id)) {
    state.seen.add(message.id);
    state.sums.input += message.usage.input_tokens ?? 0;
    state.sums.cacheWrite += message.usage.cache_creation_input_tokens ?? 0;
    state.sums.cacheRead += message.usage.cache_read_input_tokens ?? 0;
    state.sums.output += message.usage.output_tokens ?? 0;
  }
  const total = entry?.payload?.info?.total_token_usage;
  if (entry?.payload?.type === "token_count" && total) {
    state.sums.cacheRead = total.cached_input_tokens ?? 0;
    state.sums.cacheWrite = total.cache_write_input_tokens ?? 0;
    state.sums.input = Math.max(0, (total.input_tokens ?? 0) - state.sums.cacheRead - state.sums.cacheWrite);
    state.sums.output = total.output_tokens ?? 0;
  }
  const record = entry?.type === "session.usage_record" ? entry.data?.usage : null;
  if (record) {
    const cacheRead = record.cacheReadTokens ?? 0;
    const cacheWrite = record.cacheWriteTokens ?? 0;
    state.sums.cacheRead += cacheRead;
    state.sums.cacheWrite += cacheWrite;
    state.sums.input += Math.max(0, (record.inputTokens ?? 0) - cacheRead - cacheWrite);
    state.sums.output += record.outputTokens ?? 0;
  }
}

// A log's first line, parsed: where Codex and Copilot say which folder, and Codex which parent, a session has. It
// can be long (Codex puts its instructions there), so it is read up to its end, and kept since it never changes.
const firstLines = new Map();
const firstLineLimit = 4 * 1024 * 1024;
async function firstLine(file) {
  if (firstLines.has(file)) return firstLines.get(file);
  const handle = await fs.open(file, "r").catch(() => null);
  if (!handle) return null;
  let text = "";
  try {
    const chunk = Buffer.alloc(64 * 1024);
    for (let at = 0; at < firstLineLimit; at += chunk.length) {
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, at);
      if (!bytesRead) return null;
      const part = chunk.subarray(0, bytesRead).toString("utf8");
      const end = part.indexOf("\n");
      text += end >= 0 ? part.slice(0, end) : part;
      if (end >= 0) break;
    }
  } finally {
    await handle.close();
  }
  let entry = null;
  try { entry = JSON.parse(text); } catch { return null; }
  firstLines.set(file, entry);
  return entry;
}
const codexMeta = async (file) => { const p = (await firstLine(file))?.payload ?? {}; return { cwd: p.cwd, parent: p.parent_thread_id ?? null }; };

export function createAgentUsage({ home = os.homedir() } = {}) {
  const files = new Map();
  // Terminal id -> `${agent}:${session}` it reads.
  const claimed = new Map();

  async function readFile(file) {
    let state = files.get(file);
    if (!state) files.set(file, (state = { offset: 0, rest: "", sums: empty(), seen: new Set() }));
    const handle = await fs.open(file, "r").catch(() => null);
    if (!handle) return state.sums;
    try {
      const { size } = await handle.stat();
      if (size > state.offset) {
        const buffer = Buffer.alloc(size - state.offset);
        await handle.read(buffer, 0, buffer.length, state.offset);
        state.offset = size;
        const lines = (state.rest + buffer.toString("utf8")).split("\n");
        state.rest = lines.pop() ?? "";
        for (const line of lines) {
          try { addLine(state, JSON.parse(line)); } catch { /* A line cut short. */ }
        }
      }
    } finally {
      await handle.close();
    }
    return state.sums;
  }

  const listDir = async (dir) => (await fs.readdir(dir).catch(() => [])).map((name) => path.join(dir, name));
  const timed = async (session, file) => {
    const stat = await fs.stat(file).catch(() => null);
    return stat && { session, file, born: stat.birthtimeMs || stat.ctimeMs, written: stat.mtimeMs };
  };

  // OpenCode keeps sessions in SQLite; node:sqlite is there in Electron's Node, read only.
  let opencodeDb;
  async function opencode() {
    if (opencodeDb === undefined) {
      try {
        const { DatabaseSync } = await import("node:sqlite");
        opencodeDb = new DatabaseSync(path.join(home, ".local", "share", "opencode", "opencode.db"), { readOnly: true });
      } catch {
        opencodeDb = null;
      }
    }
    return opencodeDb;
  }

  // Codex's sessions of today and yesterday written since `since`, by the id that ends their file name.
  async function codexSessions(since) {
    const found = [];
    for (const day of [0, 1]) {
      const d = new Date(Date.now() - day * 86_400_000);
      const dir = path.join(home, ".codex", "sessions", String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0"));
      for (const file of (await listDir(dir)).filter((f) => /rollout-.*\.jsonl$/.test(f))) {
        const entry = await timed(/([0-9a-f-]{36})\.jsonl$/.exec(file)?.[1] ?? file, file);
        if (entry && entry.written >= since) found.push(entry);
      }
    }
    return found;
  }

  // The agent's sessions in `cwd` written since `since`: { session, file?, born, written }.
  async function sessionsIn(agent, cwd, since) {
    let found = [];
    if (agent === "claude") {
      found = await Promise.all((await listDir(claudeProjectDir(cwd, home))).filter((f) => f.endsWith(".jsonl"))
        .map((f) => timed(path.basename(f, ".jsonl"), f)));
    } else if (agent === "codex") {
      // Codex keeps every folder's sessions together; the first line names the folder, and a subagent's its parent.
      // Subagents are their parent's, never a terminal's own.
      for (const entry of await codexSessions(since)) {
        const meta = await codexMeta(entry.file);
        if (meta.cwd === cwd && !meta.parent) found.push(entry);
      }
    } else if (agent === "copilot") {
      for (const dir of await listDir(path.join(home, ".copilot", "session-state"))) {
        const file = path.join(dir, "events.jsonl");
        const entry = await timed(path.basename(dir), file);
        if (entry && entry.written >= since && (await firstLine(file))?.data?.context?.cwd === cwd) found.push(entry);
      }
    } else if (agent === "opencode") {
      const db = await opencode();
      found = db ? db.prepare("select id, time_created, time_updated from session_v2 where directory = ? and parent_id is null and time_updated >= ?")
        .all(cwd, since).map((row) => ({ session: String(row.id), born: Number(row.time_created), written: Number(row.time_updated) })) : [];
    }
    return found.filter((s) => s && s.written >= since);
  }

  async function sums(agent, session, cwd) {
    if (agent === "opencode") {
      const db = await opencode();
      // Its own sub sessions count with it.
      const rows = db ? db.prepare("select tokens_input i, tokens_output o, tokens_cache_read r, tokens_cache_write w from session_v2 where id = ? or parent_id = ?").all(session, session) : [];
      return rows.reduce((s, row) => ({ input: s.input + Number(row.i), output: s.output + Number(row.o), cacheRead: s.cacheRead + Number(row.r), cacheWrite: s.cacheWrite + Number(row.w) }), empty());
    }
    if (agent === "claude") {
      // Its own subagents (the Task tool) log beside it, in <session>/subagents/.
      const dir = claudeProjectDir(cwd, home);
      const own = (await listDir(path.join(dir, session, "subagents"))).filter((f) => f.endsWith(".jsonl"));
      const total = empty();
      for (const file of [path.join(dir, `${session}.jsonl`), ...own]) {
        const part = await readFile(file);
        for (const key of Object.keys(total)) total[key] += part[key];
      }
      return total;
    }
    const file = agent === "copilot" ? path.join(home, ".copilot", "session-state", session, "events.jsonl")
      : null;
    if (agent === "codex") {
      // The session and the subagents it started (their parent named in their first line), each with its own totals.
      const total = empty();
      for (const entry of await codexSessions(0)) {
        if (entry.session !== session && (await codexMeta(entry.file)).parent !== session) continue;
        const part = await readFile(entry.file);
        for (const key of Object.keys(total)) total[key] += part[key];
      }
      return total;
    }
    return file ? { ...(await readFile(file)) } : empty();
  }

  // `terminals`: { id, agent, cwd, since, session? } for each terminal an agent runs in. Answers by terminal id
  // { ...tokens, session }, the session it read, for MakeWork to keep.
  async function usage(terminals) {
    for (const [id] of claimed) if (!terminals.some((t) => t.id === id)) claimed.delete(id);
    for (const t of terminals) if (t.session) claimed.set(t.id, `${t.agent}:${t.session}`);
    const taken = new Set(claimed.values());
    const answer = {};
    for (const t of [...terminals].sort((a, b) => a.since - b.since)) {
      let key = claimed.get(t.id);
      if (!key || !key.startsWith(`${t.agent}:`)) {
        const found = (await sessionsIn(t.agent, t.cwd, t.since - startSlackMs)).filter((s) => !taken.has(`${t.agent}:${s.session}`));
        const made = found.filter((s) => s.born >= t.since - startSlackMs).sort((a, b) => a.born - b.born)[0];
        const session = (made ?? found.sort((a, b) => b.written - a.written)[0])?.session;
        if (!session) continue;
        key = `${t.agent}:${session}`;
        claimed.set(t.id, key);
        taken.add(key);
      }
      const session = key.slice(t.agent.length + 1);
      answer[t.id] = { ...(await sums(t.agent, session, t.cwd)), session };
    }
    return answer;
  }

  return { usage, readFile };
}
