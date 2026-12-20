// Types for electron/agentUsage.js, which the main process runs as plain JavaScript.
export interface Tokens { input: number; cacheWrite: number; cacheRead: number; output: number }
export const usageAgents: string[];
export function claudeProjectDir(cwd: string, home?: string): string;
export function addLine(state: { sums: Tokens; seen: Set<string> }, entry: unknown): void;
export function createAgentUsage(options?: { home?: string }): {
  usage(terminals: { id: number; agent: string; cwd: string; since: number; session?: string }[]): Promise<Record<number, Tokens & { session: string }>>;
  readFile(file: string): Promise<Tokens>;
};
