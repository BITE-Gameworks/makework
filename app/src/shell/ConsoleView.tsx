// The workspace's console: shells in the workspace's readable folder, shown like a code channel's terminals. They
// keep running while another view is open.
import { Show, createEffect, createResource, createSignal } from "solid-js";
import Notice from "../ui/Notice";
import { desktop, desktopError } from "../core/desktop";
import type { TerminalTrust } from "../core/desktopTypes";
import Select from "../ui/Select";
import { Icon } from "../theme/icons";
import TerminalPanel from "../plugins/builtin/code/TerminalPanel";
import CoderAccess from "./CoderAccess";
import { forgetTerminals, savedTerminals, tabTitle, terminals } from "../plugins/builtin/code/terminals";
import { removeLeftoverHelpers, resumeSession } from "../agents/sessionTools";
import { consoleFolder, consoleOptions, consolePlace, findShells, openConsole, rememberShell, rememberedShell } from "./consoles";
import "../plugins/builtin/code/code.css";
import "./ConsoleView.css";

const agentLabel = (agent: string) => ({ claude: "Claude Code", codex: "Codex", copilot: "Copilot", opencode: "OpenCode" })[agent] ?? agent;

const sandboxNote = "The console runs inside the Flatpak's sandbox, with only its own bash and sh. To use this computer's shells and "
  + "programs, allow it in a terminal: flatpak override --user --talk-name=org.freedesktop.Flatpak com.makework.app";

export default function ConsoleView(props: { workspaceId: string }) {
  // The view is made anew for each workspace.
  // eslint-disable-next-line solid/reactivity
  const workspaceId = props.workspaceId;
  const place = consolePlace(workspaceId);
  const [shell, setShell] = createSignal(rememberedShell(workspaceId));
  const [shells] = createResource(findShells);
  const selected = () => shells()?.includes(shell()) ? shell() : "";
  const picker = () => (
    <Select label="Default console shell" value={selected()}
      options={[{ value: "", label: "System default" }, ...(shells() ?? []).map((name) => ({ value: name, label: name }))]}
      onChange={(value) => { setShell(value); rememberShell(workspaceId, value); }} />
  );
  const [trust, { mutate: setTrust }] = createResource(async () => await desktop?.code?.terminalTrust?.(workspaceId) ?? "ask");
  const changeTrust = async (level: TerminalTrust) => {
    setError("");
    try {
      setTrust(await desktop!.code!.setTerminalTrust!(workspaceId, level));
    } catch (e) {
      setError(desktopError(e).message);
    }
  };
  const trustPicker = () => (
    <Show when={desktop?.code?.setTerminalTrust}>
      <Select<TerminalTrust> label="Starting terminals and sub agents" value={trust() ?? "ask"} onChange={(level) => void changeTrust(level)}
        options={[
          { value: "ask", label: "Ask before starting" },
          { value: "session", label: "Allow until MakeWork closes" },
          { value: "always", label: "Always allow" },
        ]} />
    </Show>
  );
  const [available] = createResource(async () => !!(await desktop?.code?.terminalsAvailable()));
  const [sandboxed] = createResource(async () => !!(await desktop?.code?.terminalsSandboxed?.()));
  const [sandboxNoted, setSandboxNoted] = createSignal(false);
  const [error, setError] = createSignal("");
  const list = () => terminals[place] ?? [];

  const open = async () => {
    setError("");
    try {
      await openConsole(workspaceId);
    } catch (e) {
      setError(desktopError(e).message);
    }
  };

  // What was open when the app last closed, offered once before a fresh console opens.
  const [saved, setSaved] = createSignal(list().length ? [] : savedTerminals(place));
  // Also continued by a message to its Coder in chat (agents/inbox.ts).
  const offered = () => saved().length > 0 && !list().some((t) => t.agent && saved().some((s) => s.agent === t.agent && s.coderId === t.coderId && s.sessionId === t.sessionId));
  const savedAgents = () => saved().filter((t) => t.parent === undefined);
  const resume = async () => {
    const session = saved();
    setSaved([]);
    try {
      await resumeSession(place, await consoleOptions(workspaceId), session);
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
  const [tempBytes, { mutate: setTempBytes }] = createResource(async () => await desktop?.code?.tempSize?.(workspaceId, consoleFolder(workspaceId)) ?? 0);
  const clearTemp = async () => {
    await desktop?.code?.clearTemp(workspaceId, consoleFolder(workspaceId));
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
      <Show when={available() && offered()}>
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
              {trustPicker()}
              {picker()}
              <button class="mw-button mw-box" onClick={() => void open()}><Icon name="terminal" /> New console</button>
            </div>
          }>
            <TerminalPanel place={place} actions={<>{trustPicker()}{picker()}</>} onNew={() => void open()} newLabel="New console" fill />
          </Show>
        </Show>
      </Show>
    </div>
  );
}
