// The sidebar beside a terminal, in its panel and in a terminal window: its sub agents, the tokens spent, and the files
// shown in it.
import { For, Show, createResource } from "solid-js";
import { desktop } from "../../../core/desktop";
import { Icon } from "../../../theme/icons";
import PanelSection from "../../../ui/PanelSection";
import ResizeHandle from "../../../ui/ResizeHandle";
import type { SidebarTerminal } from "./awayTerminals";
import { agentsOpen, agentsWidth, saveAgentsWidth, setAgentsOpen, setAgentsWidth } from "./panels";
import { showTerminalFile, tabTitle, terminalPicture } from "./terminals";

export type Spent = { input: number; cacheWrite: number; cacheRead: number; output: number };
export const spentPollMs = 5000;
const totalOf = (s: Spent) => s.input + s.cacheWrite + s.cacheRead + s.output;
const tokenText = (n: number) => n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n);

// The tokens the agents among these terminals spent, and their sessions, by terminal key; null when there are none.
export async function askUsage(list: SidebarTerminal[]): Promise<Record<number, Spent & { session: string }> | null> {
  const agents = list.filter((t) => t.agent && t.process != null);
  if (!agents.length || !desktop?.code?.agentUsage) return null;
  const answer: Record<number, Spent & { session: string }> = await desktop.code.agentUsage(agents.map((t) => ({ id: t.process!, agent: t.agent!, session: t.sessionId })))
    .catch(() => ({}));
  return Object.fromEntries(agents.flatMap((t) => (answer[t.process!] ? [[t.key, answer[t.process!]!]] : [])));
}

export function SidebarButton() {
  return (
    <button class="icon-button" classList={{ on: agentsOpen() }} title={agentsOpen() ? "Hide sidebar" : "Show sidebar"}
      aria-label="Sidebar" aria-pressed={agentsOpen()} onClick={() => setAgentsOpen(!agentsOpen())}>
      <Icon name={agentsOpen() ? "panel-close" : "panel-open"} />
    </button>
  );
}

// `shown`: the key of the terminal on screen, the terminal's own or a sub agent's.
export default function TerminalSidebar(props: {
  terminal: SidebarTerminal; agents: SidebarTerminal[]; shown: number | null; spent: Record<number, Spent>;
  onShow: (key: number) => void; onRemove: (key: number) => void;
}) {
  const shownItem = () => props.agents.find((a) => a.key === props.shown) ?? props.terminal;
  const spent = () => [props.terminal, ...props.agents].reduce((sum, t) => sum + (props.spent[t.key] ? totalOf(props.spent[t.key]!) : 0), 0);
  // By key, so a row stays the same element while its agent's state changes.
  const keys = () => props.agents.map((a) => a.key);
  const agent = (key: number) => props.agents.find((a) => a.key === key);
  const files = () => [...shownItem().shown ?? []].reverse();
  return (
    <aside class="code-terminal-agents" aria-label="Sidebar" style={{ width: agentsWidth() === null ? undefined : `${agentsWidth()}px` }}>
      <ResizeHandle edge="left" label="Resize sidebar" setWidth={setAgentsWidth} save={saveAgentsWidth} />
      <Show when={props.agents.length}>
        <PanelSection title="Sub agents">
          <button class="mw-list-row code-terminal-agent" classList={{ active: props.shown === props.terminal.key }}
            onClick={() => props.onShow(props.terminal.key)}>
            <Icon name="terminal" size={14} /><span class="code-terminal-agent-name">{tabTitle(props.terminal)}</span>
          </button>
          <div class="code-terminal-agent-tree">
            <For each={keys()}>{(key) =>
              <Show when={agent(key)}>{(a) =>
                <SubAgent agent={a()} shown={props.shown === key} onShow={() => props.onShow(key)} onRemove={() => props.onRemove(key)} />
              }</Show>
            }</For>
          </div>
        </PanelSection>
      </Show>
      <Show when={spent() > 0}>
        <PanelSection title="Tokens">
          <div class="code-terminal-tokens">
            <TokenLine label={tabTitle(props.terminal)} spent={props.spent[props.terminal.key]} />
            <For each={props.agents}>{(a) => <TokenLine label={a.role ?? a.title} spent={props.spent[a.key]} />}</For>
            <Show when={props.agents.length}>
              <div class="code-terminal-token-total"><span>Total</span><span>{tokenText(spent())}</span></div>
            </Show>
          </div>
        </PanelSection>
      </Show>
      <PanelSection title="Session files">
        <Show when={files().length} fallback={<p class="code-hint">Pictures and files the agent shows or names appear here.</p>}>
          <For each={files()}>{(path) => <ShownFile process={shownItem().process} path={path} />}</For>
        </Show>
      </PanelSection>
    </aside>
  );
}

// A picture or file an agent showed: a thumbnail for pictures, its path for the rest.
function ShownFile(props: { process: number | null; path: string }) {
  const [picture] = createResource(() => {
    const id = props.process;
    return id != null && /\.(?:png|jpe?g|gif|webp|svg|bmp|avif)$/i.test(props.path) ? { id, path: props.path } : null;
  }, ({ id, path }) => terminalPicture(id, path));
  const open = () => { const id = props.process; if (id != null) void showTerminalFile(id, props.path); };
  return (
    <button class="mw-list-row code-terminal-shown-file" title={`Show ${props.path}`} onClick={open}>
      <Show when={picture()} fallback={<Icon name="file" size={14} />}><img src={picture()!} alt="" /></Show>
      <span>{props.path.split(/[\\/]/).pop()}</span>
    </button>
  );
}

// One agent's tokens: all it read and wrote, with the parts (cached reads cost about a tenth) on hover.
function TokenLine(props: { label: string; spent?: Spent }) {
  const detail = () => props.spent
    ? `New input ${tokenText(props.spent.input)}, cache written ${tokenText(props.spent.cacheWrite)}, cache read ${tokenText(props.spent.cacheRead)}, output ${tokenText(props.spent.output)}`
    : "Not found in its logs (Claude Code and Codex only)";
  return (
    <div class="code-terminal-token-line" title={detail()}>
      <span>{props.label}</span><span>{props.spent ? tokenText(totalOf(props.spent)) : "–"}</span>
    </div>
  );
}

// A sub agent's row: its role, state and last report.
function SubAgent(props: { agent: SidebarTerminal; shown: boolean; onShow: () => void; onRemove: () => void }) {
  const state = () => props.agent.starting ? "Starting"
    : props.agent.running ? (props.agent.busy ? "Working" : props.agent.summary ? "Reported" : "Waiting")
    : props.agent.exitCode === 0 ? "Done" : props.agent.exitCode === null ? "Stopped" : "Failed";
  return (
    <div class="mw-list-row code-terminal-agent code-terminal-agent-child" classList={{ active: props.shown }} role="button" tabIndex={0}
      onClick={() => props.onShow()} onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && props.onShow()}
      title={props.agent.summary || props.agent.title}>
      <span class={`code-terminal-agent-state ${state().toLowerCase()}`} aria-hidden="true" />
      <span class="code-terminal-agent-text">
        <span class="code-terminal-agent-name">{props.agent.title}</span>
        <span class="code-terminal-agent-summary">{state() === "Waiting" ? "Waiting for input" : props.agent.summary || state()}</span>
      </span>
      <Show when={props.agent.running}>
        <button class="icon-button" title="Stop" aria-label="Stop" onClick={(e) => { e.stopPropagation(); if (props.agent.process != null) desktop?.code?.killTerminal(props.agent.process); }}><Icon name="stop" size={14} /></button>
      </Show>
      <button class="icon-button" title="Remove: stops it and deletes its temporary bot" aria-label="Remove"
        onClick={(e) => { e.stopPropagation(); props.onRemove(); }}>
        <Icon name="delete" size={14} />
      </button>
    </div>
  );
}
