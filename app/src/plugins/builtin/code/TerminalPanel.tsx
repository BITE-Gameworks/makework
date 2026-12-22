// The terminal panel under the editor: a tab per terminal or Run, the active one's screen, and its height. A tab can
// be popped out into a terminal window (the bar's button, its right-click menu, or dragged out of the window); while
// it is out, the panel says so in its place.
import { For, Show, createEffect, createResource, createSignal, onCleanup, onMount, type JSX } from "solid-js";
import { canPopOutWindows } from "../../../core/popout";
import { Icon } from "../../../theme/icons";
import { openContextMenu } from "../../../ui/contextMenu";
import ResizeHandle from "../../../ui/ResizeHandle";
import { newWindowEntry } from "../../../shell/windowMenu";
import { saveTerminalHeight, setTerminalHeight, terminalHeight } from "./panels";
import TabClose from "./TabClose";
import {
  activeTerminal, attach, childTerminals, closeTerminal, fitTerminal, moveBack, popOut, processOfTerminal, rerun, setActiveTerminal,
  setSessionId, showTerminalFile, stopTerminal, tabHint, tabTerminals, terminals, tabTitle, terminalPicture, viewAgent, viewedAgent, type CodeTerminal,
} from "./terminals";
import { agentsOpen, agentsWidth, saveAgentsWidth, setAgentsOpen, setAgentsWidth } from "./panels";
import PanelSection from "../../../ui/PanelSection";
import { desktop } from "../../../core/desktop";

// How far a pressed tab moves before it is being dragged rather than clicked.
const dragStart = 6;

// `fill`: takes the whole view (the workspace console) instead of a resizable strip. `newLabel`: what the + opens.
export default function TerminalPanel(props: { place: string; onNew: () => void; newLabel?: string; fill?: boolean; actions?: JSX.Element }) {
  let host!: HTMLDivElement;
  const list = () => tabTerminals(props.place);
  const agents = () => { const t = active(); return t ? childTerminals(props.place, t.key) : []; };
  // Tokens every agent here spent, by terminal key. Asked for with the sidebar closed too: the answer also names each
  // agent's session, which resuming needs.
  const [spent, setSpent] = createSignal<Record<number, Spent>>({});
  const askSpent = async () => {
    if (!desktop?.code?.agentUsage) return;
    const tree = (terminals[props.place] ?? []).filter((a) => a.agent);
    if (!tree.length) return;
    const byProcess = new Map(tree.flatMap((a) => { const p = processOfTerminal(a.key); return p == null ? [] : [[p, a.key] as const]; }));
    const of = (id: number) => tree.find((a) => a.key === byProcess.get(id))!;
    const answer: Record<number, Spent & { session: string }> = await desktop.code.agentUsage([...byProcess.keys()].map((id) => ({ id, agent: of(id).agent!, session: of(id).sessionId })))
      .catch(() => ({}));
    for (const [id, found] of Object.entries(answer)) setSessionId(props.place, byProcess.get(Number(id))!, found.session);
    setSpent(Object.fromEntries(Object.entries(answer).map(([id, sums]) => [byProcess.get(Number(id))!, sums])));
  };
  const spentTimer = setInterval(() => void askSpent(), spentPollMs);
  onCleanup(() => clearInterval(spentTimer));
  createEffect(() => { void active()?.key; void agentsOpen(); void askSpent(); });
  const treeSpent = () => [active(), ...agents()].reduce((sum, t) => sum + (t && spent()[t.key] ? totalOf(spent()[t.key]) : 0), 0);
  // The terminal in the main area: the active tab's, or one of its sub agents' when picked in the sidebar.
  const shownKey = () => { const t = active(); return t ? viewedAgent(t.key) ?? t.key : null; };
  // Shells and agents have the sidebar; Runs don't.
  const sidebarOffered = () => !!active() && !active()!.command && !active()!.away;
  const shownItem = () => agents().find((a) => a.key === shownKey()) ?? active();
  const active = () => list().find((t) => t.key === activeTerminal(props.place));
  createEffect(() => {
    const key = shownKey();
    if (key !== null && !active()?.away) requestAnimationFrame(() => attach(key, host));
  });
  const resize = new ResizeObserver(() => {
    const key = shownKey();
    if (key !== null) fitTerminal(key);
  });
  onMount(() => resize.observe(host));
  onCleanup(() => resize.disconnect());

  const out = (t: CodeTerminal, at?: { x: number; y: number }) => void popOut(props.place, t.key, at);

  // A tab dragged out of the window becomes a terminal window where it was let go. The pointer is captured once the
  // drag starts, so its release is seen even outside the window.
  const [dragged, setDragged] = createSignal<number | null>(null);
  let press: { key: number; pointerId: number; x: number; y: number } | null = null;
  const onPointerDown = (t: CodeTerminal, e: PointerEvent) => {
    if (e.button !== 0 || !canPopOutWindows()) return;
    press = { key: t.key, pointerId: e.pointerId, x: e.screenX, y: e.screenY };
  };
  const onPointerMove = (e: PointerEvent) => {
    if (e.pointerId !== press?.pointerId || dragged() !== null) return;
    if (Math.hypot(e.screenX - press.x, e.screenY - press.y) < dragStart) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setDragged(press.key);
  };
  const onPointerUp = (t: CodeTerminal, e: PointerEvent) => {
    const wasDragged = dragged() === t.key;
    press = null;
    setDragged(null);
    if (!wasDragged) return;
    const outside = e.clientX < 0 || e.clientY < 0 || e.clientX >= window.innerWidth || e.clientY >= window.innerHeight;
    if (outside && !t.away) out(t, { x: e.screenX, y: e.screenY });
  };
  const cancelDrag = () => {
    press = null;
    setDragged(null);
  };

  const tabMenu = (t: CodeTerminal, e: MouseEvent) => openContextMenu(e, [
    t.away
      ? { label: "Move back", icon: "window-new", action: () => moveBack(t.key) }
      : newWindowEntry("Open in new window", () => out(t)),
    "separator",
    { label: "Close", icon: "close", action: () => closeTerminal(props.place, t.key) },
  ]);

  return (
    <section class="code-terminal" classList={{ fill: props.fill }}
      style={{ height: props.fill || terminalHeight() === null ? undefined : `${terminalHeight()}px` }}>
      <Show when={!props.fill}>
        <ResizeHandle edge="top" label="Resize terminal" setWidth={setTerminalHeight} save={saveTerminalHeight} />
      </Show>
      <div class="code-terminal-bar">
        <div class="code-tabs code-terminal-tabs mw-scroll-fade">
          <For each={list()}>{(t) =>
            <button classList={{ "code-tab": true, active: activeTerminal(props.place) === t.key, dragging: dragged() === t.key }}
              title={tabHint(t)}
              onClick={() => setActiveTerminal(props.place, t.key)}
              onAuxClick={(event) => event.button === 1 && closeTerminal(props.place, t.key)}
              onContextMenu={(event) => tabMenu(t, event)}
              onPointerDown={(event) => onPointerDown(t, event)} onPointerMove={onPointerMove}
              onPointerUp={(event) => onPointerUp(t, event)} onPointerCancel={cancelDrag}>
              <Icon name={t.away ? "window-new" : t.command ? "play" : "terminal"} size={14} /><span>{tabTitle(t)}</span>
              <Show when={childTerminals(props.place, t.key).length}>
                <span class="code-tab-agents" classList={{ waiting: childTerminals(props.place, t.key).some((c) => c.running && !c.busy) }}
                  title={childTerminals(props.place, t.key).some((c) => c.running && !c.busy) ? "Sub agents, some waiting for input" : "Sub agents"}>
                  +{childTerminals(props.place, t.key).length}
                </span>
              </Show>
              <Show when={!t.running && t.exitCode !== null}><span class={t.exitCode === 0 ? "code-exit ok" : "code-exit failed"}>{t.exitCode}</span></Show>
              <TabClose onClose={() => closeTerminal(props.place, t.key)}><Icon name="close" size={12} /></TabClose>
            </button>
          }</For>
          <button class="icon-button code-terminal-new" title={props.newLabel ?? "New terminal"} aria-label={props.newLabel ?? "New terminal"} onClick={props.onNew}><Icon name="add" /></button>
        </div>
        <Show when={active() && shownKey() !== active()!.key}>
          <button class="mw-button code-terminal-back" title={`Back to ${tabTitle(active()!)}`} onClick={() => viewAgent(active()!.key, null)}>
            <Icon name="arrow-left" size={14} />{shownItem()?.role ?? "Sub agent"}
          </button>
        </Show>
        <Show when={active()?.starting}><span class="muted" role="status">Waiting to start…</span></Show>
        <Show when={active()?.command && !active()?.away && !active()?.starting}>
          <Show when={active()?.running} fallback={
            <button class="icon-button" title="Run again" aria-label="Run again" onClick={() => void rerun(props.place, active()!.key)}><Icon name="refresh" /></button>
          }>
            <button class="icon-button" title="Stop" aria-label="Stop" onClick={() => stopTerminal(active()!.key)}><Icon name="stop" /></button>
          </Show>
        </Show>
        {props.actions}
        <Show when={canPopOutWindows() && active() && !active()!.away}>
          <button class="icon-button" title="Open in new window" aria-label="Open in new window" onClick={() => out(active()!)}><Icon name="window-new" /></button>
        </Show>
        <Show when={sidebarOffered()}>
          <button class="icon-button" classList={{ on: agentsOpen() }} title={agentsOpen() ? "Hide sidebar" : "Show sidebar"}
            aria-label="Sidebar" aria-pressed={agentsOpen()} onClick={() => setAgentsOpen(!agentsOpen())}>
            <Icon name={agentsOpen() ? "panel-close" : "panel-open"} />
          </button>
        </Show>
      </div>
      <div class="code-terminal-body" classList={{ hidden: !!active()?.away }}>
        <div class="code-terminal-host" ref={host} />
        <Show when={sidebarOffered() && agentsOpen()}>
          <aside class="code-terminal-agents" aria-label="Sidebar" style={{ width: agentsWidth() === null ? undefined : `${agentsWidth()}px` }}>
            <ResizeHandle edge="left" label="Resize sidebar" setWidth={setAgentsWidth} save={saveAgentsWidth} />
            <Show when={agents().length}>
              <PanelSection title="Sub agents">
                <button class="mw-list-row code-terminal-agent" classList={{ active: shownKey() === active()!.key }}
                  onClick={() => viewAgent(active()!.key, null)}>
                  <Icon name="terminal" size={14} /><span class="code-terminal-agent-name">{tabTitle(active()!)}</span>
                </button>
                <div class="code-terminal-agent-tree">
                  <For each={agents()}>{(agent) =>
                    <SubAgent place={props.place} agent={agent} shown={shownKey() === agent.key} onShow={() => viewAgent(active()!.key, agent.key)} />
                  }</For>
                </div>
              </PanelSection>
            </Show>
            <Show when={treeSpent() > 0}>
              <PanelSection title="Tokens">
                <div class="code-terminal-tokens">
                  <TokenLine label={tabTitle(active()!)} spent={spent()[active()!.key]} />
                  <For each={agents()}>{(agent) => <TokenLine label={agent.role ?? agent.title} spent={spent()[agent.key]} />}</For>
                  <Show when={agents().length}>
                    <div class="code-terminal-token-total"><span>Total</span><span>{tokenText(treeSpent())}</span></div>
                  </Show>
                </div>
              </PanelSection>
            </Show>
            <PanelSection title="Session files">
              <Show when={shownItem()?.shown?.length} fallback={<p class="code-hint">Pictures and files the agent shows or names appear here.</p>}>
                <For each={[...shownItem()!.shown!].reverse()}>{(path) => <ShownFile terminal={shownItem()!.key} path={path} />}</For>
              </Show>
            </PanelSection>
          </aside>
        </Show>
      </div>
      <Show when={active()?.away}>
        <div class="code-terminal-away mw-fade-in">
          <p class="code-hint">This terminal is in its own window.</p>
          <div class="code-run-actions">
            <button class="mw-button mw-box" onClick={() => out(active()!)}>Show window</button>
            <button class="mw-button mw-box" onClick={() => moveBack(active()!.key)}>Move back</button>
          </div>
        </div>
      </Show>
    </section>
  );
}

// A picture or file an agent showed: a thumbnail for pictures, its path for the rest.
function ShownFile(props: { terminal: number; path: string }) {
  const process = () => processOfTerminal(props.terminal);
  const [picture] = createResource(() => {
    const id = process();
    return id != null && /\.(?:png|jpe?g|gif|webp|svg|bmp|avif)$/i.test(props.path) ? { id, path: props.path } : null;
  }, ({ id, path }) => terminalPicture(id, path));
  const open = () => { const id = process(); if (id != null) void showTerminalFile(id, props.path); };
  return (
    <button class="mw-list-row code-terminal-shown-file" title={`Show ${props.path}`} onClick={open}>
      <Show when={picture()} fallback={<Icon name="file" size={14} />}><img src={picture()!} alt="" /></Show>
      <span>{props.path.split(/[\\/]/).pop()}</span>
    </button>
  );
}

// A sub agent's row in the sidebar: its role, state and last report; picking it shows its terminal in the main area.
type Spent = { input: number; cacheWrite: number; cacheRead: number; output: number };
const spentPollMs = 5000;
const totalOf = (s: Spent) => s.input + s.cacheWrite + s.cacheRead + s.output;
const tokenText = (n: number) => n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n);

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

function SubAgent(props: { place: string; agent: CodeTerminal; shown: boolean; onShow: () => void }) {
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
        <button class="icon-button" title="Stop" aria-label="Stop" onClick={(e) => { e.stopPropagation(); stopTerminal(props.agent.key); }}><Icon name="stop" size={14} /></button>
      </Show>
      <button class="icon-button" title="Remove: stops it and deletes its temporary bot" aria-label="Remove"
        onClick={(e) => { e.stopPropagation(); stopTerminal(props.agent.key); closeTerminal(props.place, props.agent.key); }}>
        <Icon name="delete" size={14} />
      </button>
    </div>
  );
}
