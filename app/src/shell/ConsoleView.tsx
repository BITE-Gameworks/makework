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
import CoderAccess from "./CoderAccess";
import { forgetTerminals, openTerminal, savedTerminals, tabTitle, terminals } from "../plugins/builtin/code/terminals";
import { removeLeftoverHelpers, resumeSession } from "../agents/sessionTools";
import "../plugins/builtin/code/code.css";
import "./ConsoleView.css";

const agentLabel = (agent: string) => ({ claude: "Claude Code", codex: "Codex", copilot: "Copilot", opencode: "OpenCode" })[agent] ?? agent;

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

  const options = () => ({
    workspaceId, channelId: 0, shell: selected() || undefined,
    workspaceName: contentSync(workspaceId)?.folderName?.() ?? workspaces.byId[workspaceId]?.info.name ?? workspaceId,
  });
  const open = async () => {
    setError("");
    try {
      await openTerminal(place, options(), "Console", null);
    } catch (e) {
      setError(desktopError(e).message);
    }
  };

  // What was open when the app last closed, offered once before a fresh console opens.
  const [saved, setSaved] = createSignal(list().length ? [] : savedTerminals(place));
  const savedAgents = () => saved().filter((t) => t.parent === undefined);
  const resume = async () => {
    const session = saved();
    setSaved([]);
    try {
      await resumeSession(place, options(), session);
    } catch (e) {
      setError(desktopError(e).message);
    }
  };
  const startFresh = () => {
    void removeLeftoverHelpers(saved());
    setSaved([]);
    forgetTerminals(place);
    if (!list().length) void open();
  };

  // Temporary files (pasted pictures) are offered for clearing once they take this much.
  const tempLimit = 500 * 1024 * 1024;
  const [tempBytes, { mutate: setTempBytes }] = createResource(async () => await desktop?.code?.tempSize?.(workspaceId, options().workspaceName) ?? 0);
  const clearTemp = async () => {
    await desktop?.code?.clearTemp(workspaceId, options().workspaceName);
    setTempBytes(0);
  };

  let started = false;
  createEffect(() => {
    if (!available() || shells.loading || started) return;
    started = true;
    if (!list().length && !saved().length) void open();
  });

  return (
    <div class="view workspace-console">
      <Notice message={error()} onDismiss={() => setError("")} />
      <Notice tone="info" message={sandboxed() && !sandboxNoted() ? sandboxNote : ""} onDismiss={() => setSandboxNoted(true)} />
      <Show when={available()}><CoderAccess workspaceId={workspaceId} /></Show>
      <Show when={(tempBytes() ?? 0) > tempLimit}>
        <div class="mw-notice mw-box info coder-access" role="status">
          <Icon name="info" size={16} />
          <span class="mw-notice-text">The console's temporary files (pasted pictures, in .makework/temp) take {Math.round((tempBytes() ?? 0) / 1024 / 1024)} MB.</span>
          <button class="mw-button primary" onClick={() => void clearTemp()}>Clear</button>
          <button class="icon-button" title="Dismiss" aria-label="Dismiss" onClick={() => setTempBytes(0)}><Icon name="close" size={14} /></button>
        </div>
      </Show>
      <Show when={available() && saved().length}>
        <div class="mw-notice mw-box info coder-access" role="status">
          <Icon name="info" size={16} />
          <span class="mw-notice-text">
            Open when MakeWork closed: {savedAgents().map((t) => (t.agent ? tabTitle({ ...t, label: agentLabel(t.agent), command: null, running: false, exitCode: null, away: false }) : t.title)).join(", ")}
            {saved().length > savedAgents().length ? `, and ${saved().length - savedAgents().length} sub agents` : ""}.
          </span>
          <button class="mw-button primary" onClick={() => void resume()}>Resume</button>
          <button class="mw-button" onClick={startFresh}>Start fresh</button>
        </div>
      </Show>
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
