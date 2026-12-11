// MCP servers for agents (docs/agents.md, MCP servers): local ones are programs this computer runs, speaking JSON-RPC
// one message per line on stdin and stdout; remote ones are addresses, asked from here so a server without CORS
// headers still answers. No Electron imports, so tests can load this.

const stderrKept = 4000;
const requestTimeoutMs = 5 * 60_000;

// A command line split into the program and its arguments: spaces separate, quotes group, nothing else is special.
export function splitCommand(line) {
  const parts = [];
  let current = "";
  let quote = null;
  let started = false;
  for (const char of String(line)) {
    if (quote) {
      if (char === quote) quote = null;
      else current += char;
    } else if (char === "\"" || char === "'") {
      quote = char;
      started = true;
    } else if (/\s/.test(char)) {
      if (started) parts.push(current);
      current = "";
      started = false;
    } else {
      current += char;
      started = true;
    }
  }
  if (started) parts.push(current);
  return parts;
}

// `send(target, channel, ...args)` posts to the page that started a program.
export function createMcpPrograms({ spawn, send }) {
  const running = new Map();

  const stop = (id) => {
    const program = running.get(id);
    if (!program) return;
    running.delete(id);
    program.child.kill();
  };

  return {
    start(target, id, command, env) {
      const [program, ...args] = splitCommand(command);
      if (!program) throw new Error("The MCP server has no program to run.");
      stop(id);
      // Windows finds npx, uvx and the like only as .cmd files, which need its shell.
      const child = spawn(program, args, { env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "pipe"], shell: process.platform === "win32", windowsHide: true });
      const entry = { child, target, stderr: "" };
      running.set(id, entry);
      let pending = "";
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk) => {
        pending += chunk;
        let end;
        while ((end = pending.indexOf("\n")) >= 0) {
          const line = pending.slice(0, end).trim();
          pending = pending.slice(end + 1);
          if (line) send(target, "mcp:message", id, line);
        }
      });
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk) => { entry.stderr = (entry.stderr + chunk).slice(-stderrKept); });
      const ended = (reason) => {
        if (running.get(id) !== entry) return;
        running.delete(id);
        send(target, "mcp:exit", id, reason, entry.stderr);
      };
      child.on("error", (e) => ended(e.message));
      child.on("exit", (code, signal) => ended(signal ? `stopped by ${signal}` : `exited with code ${code}`));
      target.once?.("destroyed", () => stop(id));
    },
    write(id, line) {
      const program = running.get(id);
      if (!program) throw new Error("The MCP server is not running.");
      program.child.stdin.write(`${line}\n`);
    },
    stop,
    stopAll() {
      for (const id of [...running.keys()]) stop(id);
    },
  };
}

const requests = new Map();

// One request to a remote MCP server; `id` lets the page stop it. Only http and https.
export async function mcpFetch(fetchImpl, id, address, init) {
  const url = new URL(address);
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("MCP servers are reached over http or https.");
  const stop = new AbortController();
  requests.set(id, stop);
  try {
    const response = await fetchImpl(url.href, {
      method: init?.method ?? "POST",
      headers: init?.headers ?? {},
      body: init?.body ?? undefined,
      signal: AbortSignal.any([stop.signal, AbortSignal.timeout(requestTimeoutMs)]),
    });
    return {
      status: response.status,
      type: response.headers.get("content-type") ?? "",
      session: response.headers.get("mcp-session-id") ?? "",
      body: await response.text(),
    };
  } finally {
    requests.delete(id);
  }
}

export function stopMcpFetch(id) {
  requests.get(id)?.abort();
}
