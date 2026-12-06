// The workspace's console: shells in the workspace's readable folder, shown like a code channel's terminals. They
// keep running while another view is open.
import { Show, createEffect, createResource, createSignal } from "solid-js";
import { contentSync } from "../core/content";
import { desktop, desktopError } from "../core/desktop";
import { workspaces } from "../core/workspaces";
import { Icon } from "../theme/icons";
import TerminalPanel from "../plugins/builtin/code/TerminalPanel";
import { openTerminal, terminals } from "../plugins/builtin/code/terminals";
import "../plugins/builtin/code/code.css";
import "./ConsoleView.css";

// Code channel terminals are keyed `workspace:channel`; no channel has id 0.
const consolePlace = (workspaceId: string) => `${workspaceId}:0`;

export default function ConsoleView(props: { workspaceId: string }) {
  // The view is made anew for each workspace.
  // eslint-disable-next-line solid/reactivity
  const workspaceId = props.workspaceId;
  const place = consolePlace(workspaceId);
  const [available] = createResource(async () => !!(await desktop?.code?.terminalsAvailable()));
  const [error, setError] = createSignal("");
  const list = () => terminals[place] ?? [];

  const open = async () => {
    setError("");
    const workspaceName = contentSync(workspaceId)?.folderName?.() ?? workspaces.byId[workspaceId]?.info.name ?? workspaceId;
    try {
      await openTerminal(place, { workspaceId, channelId: 0, workspaceName }, "Console", null);
    } catch (e) {
      setError(desktopError(e).message);
    }
  };

  let started = false;
  createEffect(() => {
    if (!available() || started) return;
    started = true;
    if (!list().length) void open();
  });

  return (
    <div class="view workspace-console">
      <Show when={error()}><p class="view-error mw-fade-in">{error()}</p></Show>
      <Show when={!available.loading}>
        <Show when={available()} fallback={<p class="view-note mw-fade-in">The console needs the desktop app.</p>}>
          <Show when={list().length} fallback={
            <div class="workspace-console-empty mw-fade-in">
              <button class="mw-button mw-box" onClick={() => void open()}><Icon name="terminal" /> New console</button>
            </div>
          }>
            <TerminalPanel place={place} onNew={() => void open()} fill />
          </Show>
        </Show>
      </Show>
    </div>
  );
}
