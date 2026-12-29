// Types for electron/hostTerminal.js, which the main process runs as plain JavaScript (only what tests use).
import type { ChildProcess, StdioOptions, execFile, spawn } from "node:child_process";

export function hostCommand(program: string, args: string[], cwd: string, env?: Record<string, string>): string[];
export function parseHostShells(output: string): { login: string | null; shells: string[] };
export function parseHostPrograms(output: string, names: string[]): Record<string, string>;

export interface HostTerminalOptions {
  program: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  cols: number;
  rows: number;
}

// What codeTools uses of a node-pty terminal.
export interface HostTerminal {
  onData(listener: (data: string) => void): void;
  onExit(listener: (event: { exitCode: number; signal: NodeJS.Signals | null }) => void): void;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(signal?: NodeJS.Signals): void;
}

export interface HostTerminals {
  shells(names: string[]): Promise<{ login: string | null; shells: string[] } | null>;
  programs(names: string[], folders?: string[]): Promise<Record<string, string> | null>;
  start(options: { program: string; args: string[]; cwd: string; env?: Record<string, string>; folders?: string[]; stdio?: StdioOptions }): ChildProcess;
  terminal(options: HostTerminalOptions): HostTerminal;
}

export function createHostTerminals(deps?: { spawn?: typeof spawn; execFile?: typeof execFile; loadNative?: () => unknown }): HostTerminals;
