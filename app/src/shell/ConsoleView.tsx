// The workspace's console: shells in the workspace's readable folder, shown like a code channel's terminals. They
// keep running while another view is open.
import { Show, createEffect, createResource, createSignal } from "solid-js";
import Notice from "../ui/Notice";
import { contentSync } from "../core/content";
import { desktop, desktopError } from "../core/desktop";
import { readJson, writeJson } from "../core/storage";
import Select from "../ui/Select";
import { workspaces } from "../core/workspaces";
import { Icon } from "../theme/icons";
import TerminalPanel from "../plugins/builtin/code/TerminalPanel";
import { openTerminal, terminals } from "../plugins/builtin/code/terminals";
import "../plugins/builtin/code/code.css";
import "./ConsoleView.css";

const sandboxNote = "The console runs inside the Flatpak's sandbox, with only its own bash and sh. To use this computer's shells and "
  + "programs, allow it in a terminal: flatpak override --user --talk-name=org.freedesktop.Flatpak com.makework.app";

// Code channel terminals are keyed `workspace:channel`; no channel has id 0.
const consolePlace = (workspaceId: string) => `${workspaceId}:0`;

export default function ConsoleView(props: { workspaceId: string }) {
  // The view is made anew for each workspace.
  // eslint-disable-next-line solid/reactivity
  const workspaceId = props.workspaceId;
  const place = consolePlace(workspaceId);
  const key = `mw.console.shell.${workspaceId}`;
  const [shell, setShell] = createSignal(readJson(key, ""));
  const [shells] = createResource(async () => await desktop?.code?.terminalShells?.() ?? []);
  const selected = () => shells()?.includes(shell()) ? shell() : "";
  const picker = () => (
    <Select label="Default console shell" value={selected()}
      options={[{ value: "", label: "System default" }, ...(shells() ?? []).map((name) => ({ value: name, label: name }))]}
      onChange={(value) => { setShell(value); writeJson(key, value); }} />
  );
  const [available] = createResource(async () => !!(await desktop?.code?.terminalsAvailable()));
  const [sandboxed] = createResource(async () => !!(await desktop?.code?.terminalsSandboxed?.()));
  const [sandboxNoted, setSandboxNoted] = createSignal(false);
  const [error, setError] = createSignal("");
  const list = () => terminals[place] ?? [];

  const open = async () => {
    setError("");
    const workspaceName = contentSync(workspaceId)?.folderName?.() ?? workspaces.byId[workspaceId]?.info.name ?? workspaceId;
    try {
      await openTerminal(place, { workspaceId, channelId: 0, shell: selected() || undefined, workspaceName }, "Console", null);
    } catch (e) {
      setError(desktopError(e).message);
    }
  };

  let started = false;
  createEffect(() => {
    if (!available() || shells.loading || started) return;
    started = true;
    if (!list().length) void open();
  });

  return (
    <div class="view workspace-console">
      <Notice message={error()} onDismiss={() => setError("")} />
      <Notice tone="info" message={sandboxed() && !sandboxNoted() ? sandboxNote : ""} onDismiss={() => setSandboxNoted(true)} />
      <Show when={!available.loading}>
        <Show when={available()} fallback={<p class="view-note mw-fade-in">The console needs the desktop app.</p>}>
          <Show when={list().length} fallback={
            <div class="workspace-console-empty mw-fade-in">
              {picker()}
              <button class="mw-button mw-box" onClick={() => void open()}><Icon name="terminal" /> New console</button>
            </div>
          }>
            <TerminalPanel place={place} actions={picker()} onNew={() => void open()} fill />
          </Show>
        </Show>
      </Show>
    </div>
  );
}
