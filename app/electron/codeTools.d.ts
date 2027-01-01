// Types for electron/codeTools.js, which the main process runs as plain JavaScript (only what tests use).
import type { HostTerminalOptions, HostTerminals } from "./hostTerminal.js";
import type { CodeFolders } from "./codeFolders.js";
import type { ManualDownload } from "./lspInstall.js";
import type { TextHit } from "./textSearch.js";
import type { LinkedLibraries } from "../src/core/desktopTypes";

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
  librariesFile?: string | null;
  findContent: (...args: never[]) => unknown;
  spawn: (...args: never[]) => unknown;
  loadPty: () => Promise<unknown>;
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
  folders?: Pick<CodeFolders, "folder" | "files"> | null;
  host?: Pick<HostTerminals, "shells"> & Partial<Pick<HostTerminals, "programs" | "start">> & { terminal(options: HostTerminalOptions): unknown } | null;
}): {
  startServer(sender: Page & { id?: number }, serverId: string, workspaceId: string, channelId: number, override: string | undefined,
    confirm: (what: { label: string; program: string }) => Promise<void>): Promise<{ ok: true; id: number; command: string; target?: string; library?: { from: string; c: boolean; removed?: boolean } | null; settings?: Record<string, Record<string, unknown>> }
      | { ok: false; missing: string[]; install: string | null; manual: ManualDownload | null }>;
  sendServer(id: number, text: string): void;
  stopServer(id: number): void;
  installServer(serverId: string): Promise<void>;
  importServer(serverId: string, file: string): Promise<void>;
  installedServers(): Promise<{ id: string; label: string; from: string | null; manual: ManualDownload | null; installing: boolean; size: number | null; found: string | null }[]>;
  uninstallServer(serverId: string): Promise<void>;
  linkedLibraries(serverId: string): Promise<{ standard: LinkedLibraries["standard"]; linked: Omit<LinkedLibraries["linked"][number], "shown">[] }>;
  librariesUsedBy(language: string): string[];
  linkLibrary(serverId: string, typed: string, confirm?: (folder: string) => Promise<boolean>): Promise<boolean>;
  unlinkLibrary(serverId: string, folder: string): Promise<void>;
  sync(workspaceId: string, channelId: number, entries: { path: string[]; text?: string; hash?: string }[]): Promise<{ folder: string; missing: number }>;
  search(workspaceId: string, channelId: number, query: string): Promise<({ path: string[] } & TextHit)[] | null>;
  folder(workspaceId: string, channelId: number): string;
  terminalShells(): Promise<string[]>;
  terminalsSandboxed(): Promise<boolean>;
  startTerminal(sender: Page, options: { workspaceId: string; channelId: number; command?: string; shell?: string; title?: string; folder?: string; project?: string; spareCore?: boolean; cols: number; rows: number }): Promise<number>;
  adoptTerminal(sender: Page, id: number): TerminalState;
  handTerminals(from: Page, to: Page): void;
  handedTerminals(page: Page): { id: number; state: TerminalState }[];
  restartTerminal(id: number, approve: (options: { command: string | null; folder?: string; project?: string }) => Promise<void>): Promise<void>;
  killTerminal(id: number): void;
  closeTerminal(id: number): void;
  terminalOwner(id: number): Page | null;
  terminalOrigin(id: number): Page | null;
  saveTempFile(id: number, name: string, bytes: Uint8Array): Promise<string | null>;
  writeTerminal(id: number, data: string): void;
  resizeTerminal(id: number, cols: number, rows: number): void;
};
