// The open file's language features in the code view's status bar, like VS Code's language status item: what serves
// the file and how it is doing; its popover turns them on or off for the channel on this device, restarts them, and
// shows what the server last said.
import { Match, Show, Switch as Choose, createSignal } from "solid-js";
import { Icon } from "../../../theme/icons";
import Popover from "../../../ui/Popover";
import { Switch } from "../../../ui/Switch";
import LinkedLibraries from "./LinkedLibraries";
import type { LspProgress } from "./lsp";

export type LanguageStatusKind = "off" | "paused" | "starting" | "indexing" | "ready" | "missing" | "waiting" | "stopped" | "unavailable";

export interface LanguageState {
  // What serves the file: "TypeScript (built in)", "Python language server".
  label: string;
  // The server's program, when one runs.
  program?: string;
  status: LanguageStatusKind;
  progress?: LspProgress | null;
  // The server's last word: a message it showed, or why it stopped.
  message?: string;
  // What a server that is ready does without, in a few words.
  lacks?: string;
}

const shortText: Record<LanguageStatusKind, string> = {
  off: "Off", paused: "Paused", starting: "Starting", indexing: "Indexing", ready: "", missing: "No server", waiting: "Not connected", stopped: "Stopped", unavailable: "",
};

function describe(state: LanguageState): string {
  switch (state.status) {
    case "off": return "Turned off in this channel on this device.";
    case "paused": return "Stopped while nobody was coding. The next key or file opened starts it again.";
    case "starting": return "Starting.";
    case "indexing": {
      const progress = state.progress;
      const detail = [progress?.message, progress?.percentage !== undefined ? `${Math.round(progress.percentage)}%` : ""].filter(Boolean).join(", ");
      return `${progress?.title || "Indexing"}${detail ? `: ${detail}` : ""}`;
    }
    case "ready": return "Ready.";
    case "missing": return "No language server was found for this language.";
    // The program whose server it is doesn't have the project open; the message says which.
    case "waiting": return state.message ?? "Not connected.";
    case "stopped": return "The language server stopped.";
    case "unavailable": return state.message ?? "Language servers run in the desktop app.";
  }
}

export default function LanguageStatus(props: {
  state: LanguageState;
  on: boolean;
  onSwitch: (on: boolean) => void;
  onRestart: () => void;
  install?: { action: string; from: string | null; busy: boolean } | null;
  onInstall?: () => void;
  // The server to link libraries for, where it takes any.
  libraries?: { serverId: string; label: string } | null;
}) {
  const [open, setOpen] = createSignal(false);
  const busy = () => props.state.status === "starting" || props.state.status === "indexing" || !!props.install?.busy;
  return (
    <span class="code-language">
      <button class="code-problems-button" classList={{ on: open() }} aria-expanded={open()} aria-label={`Language features: ${describe(props.state)}`}
        title={`${props.state.label}: ${describe(props.state)}`} onClick={() => setOpen(!open())}>
        <Choose fallback={<Icon name="format-code" size={14} />}>
          <Match when={busy()}><span class="mw-spinner" aria-hidden="true" /></Match>
        </Choose>
        <Show when={shortText[props.state.status] || props.state.lacks}>{(text) => <span>{text()}</span>}</Show>
      </button>
      <Popover open={open()} onClose={() => setOpen(false)} label="Language features" placement="above" align="end">
        <div class="code-language-panel">
          <div class="code-language-head">
            <span class="code-language-name">{props.state.label}</span>
            <Show when={props.state.program}><span class="code-language-program" title={props.state.program}>{props.state.program}</span></Show>
          </div>
          <p class="code-language-state">{describe(props.state)}</p>
          <Switch checked={props.on} label="Language features in this channel" onChange={props.onSwitch} />
          <div class="code-language-actions">
            <button class="mw-button mw-box" disabled={!props.on || props.state.status === "unavailable"} onClick={() => props.onRestart()}>
              <Icon name="refresh" />Restart
            </button>
            <Show when={props.libraries} keyed>{(server) => <LinkedLibraries serverId={server.serverId} label={server.label} />}</Show>
            <Show when={props.install?.from ? props.install : null}>{(install) =>
              <button class="mw-button mw-box primary" disabled={install().busy} title={`Downloads ${install().from}`} onClick={() => props.onInstall?.()}>
                <Icon name="download" />{install().busy ? "Installing…" : install().action}
              </button>}
            </Show>
          </div>
          <Show when={props.state.message !== describe(props.state) && props.state.message}><p class="code-language-message">{props.state.message}</p></Show>
        </div>
      </Popover>
    </span>
  );
}
