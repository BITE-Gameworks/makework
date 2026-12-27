// Connector tools that belong to the MakeWork terminal an agent runs in (its MCP session names it): showing files
// beside it, and sub agents, other coding agents in small terminals in its sidebar. A sub agent works as a temporary
// Coder bot of its own, a helper of the calling bot with its permissions (agents/helpers.ts), removed with its terminal.
import { needsAnswer } from "../core/attention";
import { desktop, desktopError } from "../core/desktop";
import type { BotContext } from "../plugins/types";
import {
  addShown, typeInto, type SavedTerminal, childTerminals, closeTerminal, onTerminalClosed, openTerminal, processOfTerminal, setSummary, stopTerminal,
  terminalByProcess, terminalItem, terminalOptions, terminalOutput, type CodeTerminal,
} from "../plugins/builtin/code/terminals";
import { helperNamed, helperRows, readyHelper, removeHelper } from "./helpers";
import { botConfig } from "../core/botConfig";
import { botDeviceId } from "../core/botHosts";

export interface SessionTool {
  name: string;
  description: string;
  args: Record<string, { type: "string"; description: string }>;
  required?: string[];
  readOnly?: boolean;
  run(context: BotContext, args: Record<string, string>, terminal: { place: string; key: number }): Promise<string>;
}

// Coding agent CLIs a sub agent can run, each started interactive with its first prompt. `resume` continues the
// folder's latest session, or with `pick` lets the member choose one (when several agents of a kind worked there).
// `session`: a known session resumes exactly; without one, `pick` asks the member when several of a kind worked here.
// Claude Code also takes the id of a new session, so the sessions MakeWork starts are known from the start.
type Resume = (options: { pick: boolean; model: string; session?: string }) => string;
const clis: Record<string, { label: string; command: (prompt: string, model: string, session: string) => string; resume: Resume; newSession?: boolean }> = {
  claude: {
    label: "Claude Code", newSession: true, command: (p, m, s) => `claude${modelFlag(m)} --session-id ${quote(s)} ${quote(p)}`,
    resume: ({ pick, model, session }) => `claude${modelFlag(model)} ${session ? `--resume ${quote(session)}` : pick ? "--resume" : "--continue"}`,
  },
  codex: {
    label: "Codex", command: (p, m) => `codex ${codexServer()}${modelFlag(m)} ${quote(p)}`,
    resume: ({ pick, model, session }) => `codex ${codexServer()}${modelFlag(model)} resume${session ? ` ${quote(session)}` : pick ? "" : " --last"}`,
  },
  copilot: {
    label: "Copilot", command: (p, m) => `copilot${modelFlag(m)} -i ${quote(p)}`,
    resume: ({ pick, model, session }) => `copilot${modelFlag(model)} ${session ? `--resume ${quote(session)}` : pick ? "--resume" : "--continue"}`,
  },
  opencode: {
    label: "OpenCode", command: (p, m) => `opencode${modelFlag(m)} --prompt ${quote(p)}`,
    resume: ({ model, session }) => `opencode${modelFlag(model)} ${session ? `--session ${quote(session)}` : "--continue"}`,
  },
};
const modelFlag = (model: string) => model ? ` --model ${quote(model)}` : "";
export const agentClis = Object.keys(clis);

// Single quotes work in POSIX shells and PowerShell; only the escape of a quote inside differs.
const windows = typeof navigator !== "undefined" && /win/i.test(navigator.platform);
const quote = (text: string) => windows ? `'${text.replaceAll("'", "''")}'` : `'${text.replaceAll("'", `'\\''`)}'`;

// Codex reads the folder's .codex/config.toml only in folders it trusts, so a sub agent gets the server on its command
// line, from the variables MakeWork's terminals have. A value that isn't TOML is taken as a string.
const codexServer = () => [
  windows ? `-c "mcp_servers.makework.url=$env:MAKEWORK_MCP_URL"` : `-c "mcp_servers.makework.url=$MAKEWORK_MCP_URL"`,
  `-c ${quote('mcp_servers.makework.bearer_token_env_var="MAKEWORK_MCP_TOKEN"')}`,
  `-c ${quote('mcp_servers.makework.env_http_headers={ "x-makework-terminal" = "MAKEWORK_TERMINAL" }')}`,
].join(" ");

const coderStartMs = 20_000;
// Sub agents' temporary Coders, by their terminal's key, with the bot that made them.
const temporary = new Map<number, { context: BotContext; userId: number }>();
type StartRequests = Map<string, { role: string; state: string }>;
const starts = new Map<number, StartRequests>();
const waiting = "waiting for approval";
const approvalHelp = "Wait for the member to approve the command in MakeWork or ask them about it. Don't retry or work around approval.";
let watching = false;
function watchClosing() {
  if (watching) return;
  watching = true;
  onTerminalClosed((_place, item: CodeTerminal) => {
    starts.delete(item.key);
    givenAt.delete(item.key);
    told.delete(item.key);
    const made = temporary.get(item.key);
    if (!made) return;
    temporary.delete(item.key);
    void removeHelper(made.context, made.userId);
  });
}

// A sub agent can be quiet for a moment before it takes up what it was given.
const takesUpMs = 15_000;
const givenAt = new Map<number, number>();
const working = (t: CodeTerminal) => t.busy || Date.now() - (givenAt.get(t.key) ?? 0) < takesUpMs;

const status = (t: CodeTerminal) => t.starting ? waiting
  : t.running ? (working(t) ? "started, working" : "started, waiting for input (it may have a question: read its output, answer with agent_send)")
  : t.exitCode === null ? "stopped" : `ended (${t.exitCode})`;
const findAgent = (terminal: { place: string; key: number }, name: string) => {
  const children = childTerminals(terminal.place, terminal.key);
  const wanted = name.trim().toLowerCase();
  return children.find((t) => String(t.key) === wanted || t.role?.toLowerCase() === wanted) ?? (children.length === 1 && !wanted ? children[0] : null);
};

const showFile: SessionTool = {
  name: "terminal_show",
  description: "Show the member a file (a picture, markdown, any text) beside your terminal in MakeWork, where your terminal can't. Path relative to your working folder.",
  args: { path: { type: "string", description: "The file's path." } },
  required: ["path"],
  async run(_context, args, terminal) {
    const process = processOfTerminal(terminal.key);
    if (process == null) throw new Error("Your terminal has ended.");
    const file = await desktop!.code!.readTerminalFile(process, args.path);
    addShown(terminal.place, terminal.key, file.path);
    return `Shown: ${file.path}`;
  },
};

const startAgent: SessionTool = {
  name: "agent_start",
  description: "Start a sub agent: another coding agent in a small terminal beside yours, working in the same folder as a Coder of its own with your permissions. "
    + `Returns immediately. Check agent_status for approval and progress. ${approvalHelp}`,
  args: {
    role: { type: "string", description: "A short role, such as Visuals or Tests; also its name." },
    task: { type: "string", description: "The whole task: it sees nothing else of this conversation." },
    cli: { type: "string", description: `One of ${Object.keys(clis).join(", ")}.` },
    model: { type: "string", description: "The CLI's model name, empty for its default." },
  },
  required: ["role", "task", "cli"],
  async run(context, args, terminal) {
    const cli = clis[args.cli.trim().toLowerCase()];
    if (!cli) throw new Error(`cli must be one of ${Object.keys(clis).join(", ")}.`);
    const role = args.role.trim() || "Helper";
    if (!context.granted("spawn")) throw new Error("Starting a sub agent needs the spawn permission.");
    if (!terminalOptions(terminal.key)) throw new Error("Your terminal has ended.");
    const requests: StartRequests = starts.get(terminal.key) ?? new Map();
    const name = role.toLowerCase();
    if (requests.get(name)?.state === waiting) return `${role}: ${waiting}. ${approvalHelp}`;
    if (findAgent(terminal, role)) throw new Error(`There is a sub agent named ${role} already; stop it first or pick another role.`);
    const model = args.model.trim();
    const prompt = `You are the ${role} sub agent of ${context.bot.nickname}, which started you through MakeWork. Your task:\n${args.task.trim()}\n`
      + "Work only on this task. When you are done, call agent_report with a short summary of what you did.";
    const session = cli.newSession ? crypto.randomUUID() : undefined;
    const command = cli.command(prompt, model, session ?? "");
    starts.set(terminal.key, requests);
    requests.set(name, { role, state: waiting });
    needsAnswer({ tag: `agent:${terminal.key}:${name}`, title: `${context.bot.nickname} wants to start a sub agent`, body: `${role} (${cli.label})` });
    void startSubAgent(context, terminal, role, args.cli.trim().toLowerCase(), model, command, session).then(
      () => requests.delete(name),
      (e) => {
        const message = desktopError(e).message;
        const state = message === "Not run: you cancelled it." ? "denied by the member" : `failed to start: ${message}`;
        requests.set(name, { role, state });
      },
    );
    return `${role} (${cli.label}): ${waiting}. ${approvalHelp} Check agent_status.`;
  },
};

// Opens a sub agent's terminal running `command`, as a temporary Coder of the calling bot.
async function startSubAgent(context: BotContext, terminal: { place: string; key: number }, role: string, agent: string, model: string, command: string, sessionId?: string) {
  const options = terminalOptions(terminal.key);
  if (!options) throw new Error("Your terminal has ended.");
  watchClosing();
  const nickname = `${context.bot.nickname} ${role}`;
  // Hosted by the member running this terminal, on this device, so its Coder is served on this computer.
  const settings = { _temporary: true, _device: botDeviceId() };
  const row = await helperNamed(context, "coder", nickname, settings);
  const userId = await readyHelper(context, row, nickname, settings, context.userId);
  try {
    await waitForCoder(userId);
    if (!terminalOptions(terminal.key)) throw new Error("Your terminal has ended.");
    const key = await openTerminal(terminal.place, { ...options, coderId: userId }, `${role} (${clis[agent].label})`, command,
      { parent: terminal.key, role, agent, model, botId: context.bot.id, sessionId });
    temporary.set(key, { context, userId });
    givenAt.set(key, Date.now());
  } catch (e) {
    void removeHelper(context, userId).catch((error) => console.warn("Temporary Coder not removed:", error));
    throw e;
  }
}

// The running Coder with this bot id, for sub agents resumed after a restart.
let coderContext: (botId: number) => BotContext | undefined = () => undefined;
export const setCoderContext = (find: (botId: number) => BotContext | undefined) => { coderContext = find; };

// Sub agents' temporary Coders left from before a restart, when their terminals aren't resumed.
export async function removeLeftoverHelpers(saved: SavedTerminal[]) {
  for (const botId of new Set(saved.flatMap((t) => t.botId === undefined ? [] : [t.botId]))) {
    const context = await startedCoder(botId);
    if (!context) continue;
    for (const row of await helperRows(context))
      if (botConfig(row)._temporary) await removeHelper(context, Number(row.user_id));
  }
}

// Bots start a moment after the app does.
async function startedCoder(botId: number) {
  const until = Date.now() + coderStartMs;
  while (!coderContext(botId) && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 250));
  return coderContext(botId);
}

// Opens the terminals a place had when the app last closed: shells as they were, agents resumed with their CLI's own
// resume, and sub agents under the agent that started them, once its Coder runs again.
export async function resumeSession(place: string, options: Parameters<typeof openTerminal>[1], saved: SavedTerminal[]) {
  const count = (agent: string) => saved.filter((t) => t.agent === agent).length;
  for (const top of saved.filter((t) => t.parent === undefined)) {
    const key = await openTerminal(place, { ...options, coderId: top.coderId }, top.title, null, { agent: top.agent, model: top.model, sessionId: top.sessionId });
    const cli = top.agent ? clis[top.agent] : undefined;
    if (cli) typeInto(key, `${cli.resume({ pick: count(top.agent!) > 1, model: top.model ?? "", session: top.sessionId })}\r`);
    for (const child of saved.filter((t) => t.parent === top.key)) {
      const context = child.botId === undefined ? undefined : await startedCoder(child.botId);
      const sub = child.agent ? clis[child.agent] : undefined;
      if (!context || !sub || !child.role) continue;
      await startSubAgent(context, { place, key }, child.role, child.agent!, child.model ?? "",
        sub.resume({ pick: count(child.agent!) > 1, model: child.model ?? "", session: child.sessionId }), child.sessionId)
        .catch((e) => console.warn(`Sub agent ${child.role} not resumed:`, e));
    }
  }
}

// Continues the agent that ended in this terminal, in its shell.
export async function resumeAgent(place: string, key: number) {
  const item = terminalItem(place, key);
  const cli = item?.agent ? clis[item.agent] : undefined;
  if (!cli) throw new Error("There is no agent to continue here.");
  // A line typed halfway goes first.
  typeInto(key, "\x03");
  await new Promise((resolve) => setTimeout(resolve, 300));
  typeInto(key, `${cli.resume({ pick: false, model: item?.model ?? "", session: item?.sessionId })}\r`);
}

// A new Coder is served once its bot runs on this computer.
let coderRunning: (userId: number) => boolean = () => false;
export const setCoderCheck = (check: (userId: number) => boolean) => { coderRunning = check; };
async function waitForCoder(userId: number) {
  const until = Date.now() + coderStartMs;
  while (!coderRunning(userId)) {
    if (Date.now() > until) throw new Error("The sub agent's Coder didn't start on this computer. Check that the bot is hosted here.");
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

const agentStatus: SessionTool = {
  name: "agent_status",
  description: `Check whether a sub agent is waiting for approval, denied or started. Includes reports and one agent's latest output. ${approvalHelp}`,
  args: { agent: { type: "string", description: "A role, for its output; empty for all." }, },
  readOnly: true,
  async run(_context, args, terminal) {
    const children = childTerminals(terminal.place, terminal.key);
    const requests = starts.get(terminal.key);
    if (!children.length && !requests?.size) return "No sub agents.";
    if (!args.agent.trim()) {
      const lines = children.map((t) => `- ${t.role} (${t.title}): ${status(t)}${t.summary ? `. Report: ${t.summary}` : ""}`);
      for (const { role, state } of requests?.values() ?? [])
        if (!children.some((t) => t.role === role)) lines.push(`- ${role}: ${state}`);
      return lines.join("\n");
    }
    const request = requests?.get(args.agent.trim().toLowerCase());
    if (request) return `${request.role}: ${request.state}.`;
    const agent = findAgent(terminal, args.agent);
    if (!agent) throw new Error(`No sub agent ${args.agent}.`);
    return `${agent.role}: ${status(agent)}${agent.summary ? `\nReport: ${agent.summary}` : ""}\nLatest output:\n${terminalOutput(agent.key, 3000)}`;
  },
};

const stopAgent: SessionTool = {
  name: "agent_stop",
  description: "Stop a sub agent and close its terminal (its temporary Coder goes too).",
  args: { agent: { type: "string", description: "Its role." } },
  required: ["agent"],
  async run(_context, args, terminal) {
    const agent = findAgent(terminal, args.agent);
    if (!agent) throw new Error(`No sub agent ${args.agent}.`);
    stopTerminal(agent.key);
    closeTerminal(terminal.place, agent.key);
    return `Stopped ${agent.role}.`;
  },
};

const sendToAgent: SessionTool = {
  name: "agent_send",
  description: `Type a message into a running sub agent's terminal and press Enter. Check agent_status first. ${approvalHelp}`,
  args: { agent: { type: "string", description: "Its role." }, text: { type: "string", description: "What to type." } },
  required: ["agent", "text"],
  async run(_context, args, terminal) {
    const agent = findAgent(terminal, args.agent);
    const state = starts.get(terminal.key)?.get(args.agent.trim().toLowerCase())?.state ?? (agent?.starting ? waiting : undefined);
    if (state) throw new Error(`${args.agent}: ${state}.${state === waiting ? ` ${approvalHelp}` : ""}`);
    if (!agent?.running) throw new Error(`No running sub agent ${args.agent}.`);
    typeInto(agent.key, args.text.replace(/\r?\n/g, " "));
    // Agents' TUIs take an Enter soon after pasted text as a line of it.
    await new Promise((resolve) => setTimeout(resolve, 500));
    typeInto(agent.key, "\r");
    givenAt.set(agent.key, Date.now());
    return `Sent to ${agent.role}.`;
  },
};

const reportWork: SessionTool = {
  name: "agent_report",
  description: "As a sub agent: tell the agent that started you, and the member, what you did. A few sentences.",
  args: { summary: { type: "string", description: "What you did and what is left." } },
  required: ["summary"],
  async run(_context, args, terminal) {
    const item = terminalItem(terminal.place, terminal.key);
    if (item?.parent === undefined) throw new Error("You aren't a sub agent: nobody started you with agent_start.");
    setSummary(terminal.place, terminal.key, args.summary.trim());
    return "Reported.";
  },
};

// Sub agents that went quiet since the parent last heard, said once per wait.
const told = new Set<number>();
export function waitingNews(terminal: { place: string; key: number }): string {
  const waiting: string[] = [];
  for (const child of childTerminals(terminal.place, terminal.key)) {
    if (!child.running || working(child)) { told.delete(child.key); continue; }
    if (told.has(child.key)) continue;
    told.add(child.key);
    waiting.push(child.role ?? String(child.key));
  }
  return waiting.length ? `Sub agents waiting for input: ${waiting.join(", ")}. See agent_status; answer with agent_send.` : "";
}

export const sessionTools: SessionTool[] = [showFile, startAgent, agentStatus, sendToAgent, stopAgent, reportWork];

export const sessionTerminal = (terminalId: number | undefined) => terminalId === undefined ? null : terminalByProcess(terminalId);
