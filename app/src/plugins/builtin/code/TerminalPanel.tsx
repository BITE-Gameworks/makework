// The terminal panel under the editor: a tab per terminal or Run, the active one's screen, and its height. A tab can
// be popped out into a terminal window (the bar's button, its right-click menu, or dragged out of the window); while
// it is out, the panel says so in its place.
import { For, Show, createEffect, createSignal, onCleanup, onMount, type JSX } from "solid-js";
import { canPopOutWindows } from "../../../core/popout";
import { Icon } from "../../../theme/icons";
import { openContextMenu } from "../../../ui/contextMenu";
import ResizeHandle from "../../../ui/ResizeHandle";
import CoderPicker from "../../../shell/CoderPicker";
import { newWindowEntry } from "../../../shell/windowMenu";
import { saveTerminalHeight, setTerminalHeight, terminalHeight } from "./panels";
import TabClose from "./TabClose";
import {
  activeTerminal, attach, childTerminals, closeTerminal, fitTerminal, moveBack, popOut, rerun, setActiveTerminal,
  setSessionId, sidebarTerminal, stopTerminal, tabHint, tabTerminals, terminalOptions, terminals, tabTitle, viewAgent, viewedAgent, type CodeTerminal,
} from "./terminals";
import TerminalSidebar, { SidebarButton, askUsage, spentPollMs, type Spent } from "./TerminalSidebar";
import { agentsOpen } from "./panels";

// How far a pressed tab moves before it is being dragged rather than clicked.
const dragStart = 6;

// `fill`: takes the whole view (the workspace console) instead of a resizable strip. `newLabel`: what the + opens.
export default function TerminalPanel(props: { place: string; onNew: () => void; newLabel?: string; fill?: boolean; actions?: JSX.Element }) {
  let host!: HTMLDivElement;
  const list = () => tabTerminals(props.place);
  const active = () => list().find((t) => t.key === activeTerminal(props.place));
  const agents = () => { const t = active(); return t ? childTerminals(props.place, t.key) : []; };
  // Tokens every agent here spent, by terminal key. Asked for with the sidebar closed too: the answer also names each
  // agent's session, which resuming needs.
  const [spent, setSpent] = createSignal<Record<number, Spent>>({});
  const askSpent = async () => {
    const answer = await askUsage((terminals[props.place] ?? []).map(sidebarTerminal));
    if (!answer) return;
    for (const [key, found] of Object.entries(answer)) setSessionId(props.place, Number(key), found.session);
    setSpent(answer);
  };
  const spentTimer = setInterval(() => void askSpent(), spentPollMs);
  onCleanup(() => clearInterval(spentTimer));
  createEffect(() => { void active()?.key; void agentsOpen(); void askSpent(); });
  // The terminal in the main area: the active tab's, or one of its sub agents' when picked in the sidebar.
  const shownKey = () => { const t = active(); return t ? viewedAgent(t.key) ?? t.key : null; };
  const workspaceOf = () => { const t = active(); return t ? terminalOptions(t.key)?.workspaceId : undefined; };
  // Shells and agents have the sidebar; Runs don't.
  const sidebarOffered = () => !!active() && !active()!.command && !active()!.away;
  const shownItem = () => agents().find((a) => a.key === shownKey()) ?? active();
  createEffect(() => {
    const key = shownKey();
    if (key !== null && !shownItem()?.away) requestAnimationFrame(() => attach(key, host));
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
        <Show when={shownItem()?.parent === undefined && !active()?.command && workspaceOf()}>
          {(workspaceId) => <CoderPicker place={props.place} workspaceId={workspaceId()} terminal={active()!} />}
        </Show>
        {props.actions}
        <Show when={canPopOutWindows() && active() && !active()!.away}>
          <button class="icon-button" title="Open in new window" aria-label="Open in new window" onClick={() => out(active()!)}><Icon name="window-new" /></button>
        </Show>
        <Show when={sidebarOffered()}>
          <SidebarButton />
        </Show>
      </div>
      <div class="code-terminal-body">
        <div class="code-terminal-host" classList={{ hidden: !!shownItem()?.away }} ref={host} />
        <Show when={shownItem()?.away}>
          <div class="code-terminal-away mw-fade-in">
            <p class="code-hint">This terminal is in its own window.</p>
            <div class="code-run-actions">
              <button class="mw-button mw-box" onClick={() => out(shownItem()!)}>Show window</button>
              <button class="mw-button mw-box" onClick={() => moveBack(shownItem()!.key)}>Move back</button>
            </div>
          </div>
        </Show>
        <Show when={sidebarOffered() && agentsOpen()}>
          <TerminalSidebar terminal={sidebarTerminal(active()!)} agents={agents().map(sidebarTerminal)} shown={shownKey()} spent={spent()}
            onShow={(key) => viewAgent(active()!.key, key === active()!.key ? null : key)}
            onRemove={(key) => closeTerminal(props.place, key)} />
        </Show>
      </div>
    </section>
  );
}
