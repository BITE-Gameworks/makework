// Types for electron/mcp.js, which the main process runs as plain JavaScript.
export function splitCommand(line: string): string[];
export function createMcpPrograms(options: {
  spawn: typeof import("node:child_process").spawn;
  send: (target: unknown, channel: string, ...args: unknown[]) => void;
}): {
  start(target: unknown, id: string, command: string, env: Record<string, string>): void;
  write(id: string, line: string): void;
  stop(id: string): void;
  stopAll(): void;
};
export function mcpFetch(fetchImpl: typeof fetch, id: string, address: string, init?: { method?: string; headers?: Record<string, string>; body?: string }):
  Promise<{ status: number; type: string; session: string; body: string }>;
export function stopMcpFetch(id: string): void;
