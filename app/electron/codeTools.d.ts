// Types for electron/codeTools.js, which the main process runs as plain JavaScript (only what tests use).
import type { HostTerminalOptions, HostTerminals } from "./hostTerminal.js";
import type { TextHit } from "./textSearch.js";

export function toolFailure(output: string): string;
export function cmdArg(arg: string): string;

// A window's page as far as terminals need it (Electron's WebContents).
interface Page {
  send(channel: string, ...args: unknown[]): void;
  isDestroyed(): boolean;
  once(event: "destroyed", handler: () => void): void;
}

export interface TerminalState {
  workspaceId: string;
  channelId: number;
  title: string;
  command: string | null;
  running: boolean;
  exitCode: number | null;
  backlog: string;
  project?: string | null;
}

export function createCodeTools(deps: {
  baseDir: string;
  serversDir: string;
  findContent: (...args: never[]) => unknown;
  spawn: (...args: never[]) => unknown;
  loadPty: () => Promise<unknown>;
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
  host?: Pick<HostTerminals, "shells"> & Partial<Pick<HostTerminals, "programs">> & { terminal(options: HostTerminalOptions): unknown } | null;
}): {
  sync(workspaceId: string, channelId: number, entries: { path: string[]; text?: string; hash?: string }[]): Promise<{ folder: string; missing: number }>;
  search(workspaceId: string, channelId: number, query: string): Promise<({ path: string[] } & TextHit)[] | null>;
  folder(workspaceId: string, channelId: number): string;
  installServer(serverId: string): Promise<void>;
  startServer(sender: Page & { id: number }, serverId: string, workspaceId: string, channelId: number, override: string | undefined,
    confirm: (what: { label: string; program: string }) => Promise<void>): Promise<{ ok: true; id: number; command: string } | { ok: false; missing: string[]; install: string | null }>;
  terminalShells(): Promise<string[]>;
  terminalsSandboxed(): Promise<boolean>;
  startTerminal(sender: Page, options: { workspaceId: string; channelId: number; command?: string; shell?: string; title?: string; folder?: string; project?: string; cols: number; rows: number }): Promise<number>;
  adoptTerminal(sender: Page, id: number): TerminalState;
  restartTerminal(id: number, approve: (options: { command: string | null; folder?: string; project?: string }) => Promise<void>): Promise<void>;
  killTerminal(id: number): void;
  closeTerminal(id: number): void;
  terminalOwner(id: number): Page | null;
  terminalOrigin(id: number): Page | null;
  saveTempFile(id: number, name: string, bytes: Uint8Array): Promise<string | null>;
  writeTerminal(id: number, data: string): void;
  resizeTerminal(id: number, cols: number, rows: number): void;
};
