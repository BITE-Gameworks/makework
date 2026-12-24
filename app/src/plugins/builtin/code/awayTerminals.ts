// What a popped-out terminal's window (TerminalWindow.tsx) and the page its tab stays in (terminals.ts) tell each other,
// between windows of this app: the page has the terminal's sub agents and the files shown in it, the window has its output.
import type { CodeTerminal } from "./terminals";

// A terminal as the sidebar shows it; `process` names it in every window.
export type SidebarTerminal = CodeTerminal & { process: number | null };
export interface AwayState { terminal: SidebarTerminal; agents: SidebarTerminal[] }

export type ToPage =
  // The window is there and wants the state.
  | { kind: "hello"; process: number }
  | { kind: "shown"; process: number; path: string }
  | { kind: "program"; process: number; program?: string | null; windowTitle?: string }
  // For a sub agent, by its key: open its own window, or stop it and remove its tab.
  | { kind: "open" | "remove"; process: number; key: number };
interface ToWindow { kind: "state"; process: number; state: AwayState }

const channelName = "makework-terminals";
const open = () => (typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(channelName));

export function pageLink(onMessage: (message: ToPage) => void): { send: (process: number, state: AwayState) => void } {
  const channel = open();
  channel?.addEventListener("message", (e: MessageEvent<ToPage | ToWindow>) => {
    if (e.data.kind !== "state") onMessage(e.data);
  });
  return { send: (process, state) => channel?.postMessage({ kind: "state", process, state } satisfies ToWindow) };
}

export function windowLink(process: number, onState: (state: AwayState) => void): { send: (message: ToPage) => void; close: () => void } {
  const channel = open();
  channel?.addEventListener("message", (e: MessageEvent<ToPage | ToWindow>) => {
    if (e.data.kind === "state" && e.data.process === process) onState(e.data.state);
  });
  return { send: (message) => channel?.postMessage(message), close: () => channel?.close() };
}
