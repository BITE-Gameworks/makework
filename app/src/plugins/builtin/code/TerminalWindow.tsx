// A terminal window: one code channel terminal popped out of its panel (desktop). It opens no workspace and needs no
// sign-in; it takes the running terminal over from the main process and shows it until it is moved back or the window
// is closed, which both return it to its panel (electron/codeTools.js), or until its shell is left, which ends both.
import { Show, createEffect, createSignal, onCleanup, onMount } from "solid-js";
import { userMessage } from "../../../api/client";
import { desktop, desktopError, type TerminalState } from "../../../core/desktop";
import Notices from "../../../shell/Notices";
import ViewerOverlay from "../../../shell/ViewerOverlay";
import WindowControls, { hasWindowControls } from "../../../shell/WindowControls";
import { Icon } from "../../../theme/icons";
import ContextMenu from "../../../ui/ContextMenuHost";
import { windowLink, type AwayState } from "./awayTerminals";
import { agentsOpen } from "./panels";
import TerminalSidebar, { SidebarButton, askUsage, spentPollMs, type Spent } from "./TerminalSidebar";
import { commandLine, createScreen, disposeScreen, exitLine, fillScreen, pictureCollector, type Screen } from "./terminals";
import "./code.css";

export default function TerminalWindow(props: { id: number }) {
  const code = desktop!.code!;
  const [state, setState] = createSignal<TerminalState | null>(null);
  const [error, setError] = createSignal("");
  let host!: HTMLDivElement;
  let screen: Screen | undefined;
  let collect: ((data: string) => void) | undefined;

  // What the sidebar shows is known by the page the terminal came from.
  const [away, setAway] = createSignal<AwayState | null>(null);
  const link = windowLink(props.id, setAway);
  const [spent, setSpent] = createSignal<Record<number, Spent>>({});
  const askSpent = async () => {
    const now = away();
    const answer = now && agentsOpen() ? await askUsage([now.terminal, ...now.agents]) : null;
    if (answer) setSpent(answer);
  };
  const spentTimer = setInterval(() => void askSpent(), spentPollMs);
  createEffect(() => void askSpent());
  // Runs have no sidebar.
  const sidebarOffered = () => !!away() && !state()?.command;

  const fit = () => {
    try {
      screen?.fit.fit();
    } catch {
      // Not laid out yet.
    }
  };
  const resize = new ResizeObserver(fit);
  const stop = code.onTerminal((id, event) => {
    if (id !== props.id || !screen) return;
    if (event.program !== undefined) link.send({ kind: "program", process: props.id, program: event.program });
    if (event.data !== undefined) {
      screen.term.write(event.data);
      collect?.(event.data);
    }
    // Closes this window. The page it came from does the same for its tab, unless it is gone.
    if (event.closes) return code.closeTerminal(props.id);
    if (event.exit !== undefined) {
      screen.term.write(exitLine(event.exit));
      setState((s) => s && { ...s, running: false, exitCode: event.exit! });
    }
  });
  onMount(async () => {
    try {
      screen = await createScreen(() => props.id);
      screen.term.onTitleChange((windowTitle) => link.send({ kind: "program", process: props.id, windowTitle }));
      const taken = await code.adoptTerminal(props.id);
      document.title = taken.title;
      setState(taken);
      host.replaceChildren(screen.element);
      screen.term.open(screen.element);
      fillScreen(screen.term, taken);
      collect = pictureCollector(screen.term, props.id, (path) => !!away()?.terminal.shown?.includes(path),
        (path) => link.send({ kind: "shown", process: props.id, path }));
      link.send({ kind: "hello", process: props.id });
      fit();
      code.resizeTerminal(props.id, screen.term.cols, screen.term.rows);
      screen.term.focus();
      resize.observe(host);
    } catch (e) {
      setError(userMessage(desktopError(e)));
    }
  });
  onCleanup(() => {
    stop();
    link.close();
    clearInterval(spentTimer);
    resize.disconnect();
    if (screen) disposeScreen(screen.term);
  });

  const runAgain = async () => {
    const command = state()?.command;
    if (!screen || !command) return;
    try {
      await code.restartTerminal(props.id);
      screen.term.reset();
      screen.term.write(commandLine(command));
      setState((s) => s && { ...s, running: true, exitCode: null });
    } catch (e) {
      screen.term.write(`\x1b[31m${desktopError(e).message}\x1b[0m\r\n`);
      setState((s) => s && { ...s, running: false });
    }
  };

  return (
    <div class="code-terminal-window" classList={{ "has-window-controls": hasWindowControls }}>
      <div class="code-terminal-bar" data-drag-region>
        <Icon name={state()?.command ? "play" : "terminal"} size={14} />
        <span class="code-terminal-window-title" data-drag-region>{state()?.title ?? "Terminal"}</span>
        <Show when={!state()?.running && state()?.exitCode != null}>
          <span class={state()!.exitCode === 0 ? "code-exit ok" : "code-exit failed"}>{state()!.exitCode}</span>
        </Show>
        <Show when={state()?.command}>
          <Show when={state()?.running} fallback={
            <button class="icon-button" title="Run again" aria-label="Run again" onClick={() => void runAgain()}><Icon name="refresh" /></button>
          }>
            <button class="icon-button" title="Stop" aria-label="Stop" onClick={() => code.killTerminal(props.id)}><Icon name="stop" /></button>
          </Show>
        </Show>
        <Show when={state()}>
          <button class="icon-button" title="Move back to its panel" aria-label="Move back" onClick={() => code.returnTerminal(props.id)}><Icon name="window-new" /></button>
        </Show>
        <Show when={sidebarOffered()}><SidebarButton /></Show>
      </div>
      <Show when={error()}><p class="code-note">{error()}</p></Show>
      <div class="code-terminal-body">
        <div class="code-terminal-host" ref={host} />
        <Show when={agentsOpen() && sidebarOffered() && away()}>
          {(now) => <TerminalSidebar terminal={now().terminal} agents={now().agents} shown={now().terminal.key} spent={spent()}
            onShow={(key) => key !== now().terminal.key && link.send({ kind: "open", process: props.id, key })}
            onRemove={(key) => link.send({ kind: "remove", process: props.id, key })} />}
        </Show>
      </div>
      <ViewerOverlay />
      <Notices />
      <ContextMenu />
      <WindowControls />
    </div>
  );
}
