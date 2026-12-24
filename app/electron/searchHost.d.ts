// Types for electron/searchHost.js, which the main process runs as plain JavaScript.
import type { CommandQuestion } from "./commandApproval.js";

// SearXNG on this computer for search plugins, as the app runs it.
export interface SearchHostStatus {
  // The plugins that have it on, and those it was downloaded for.
  on: string[];
  kept: string[];
  state: "resting" | "getting" | "starting" | "ready" | "failed";
  address: string | null;
  version: string | null;
  progress: { text: string; done: number; total: number | null; error: string | null } | null;
  error: string | null;
  // Why containers can't run here, what to install for it, and what allows it in a terminal (src/ainode/engine.ts).
  problem: string | null;
  get: { name: string; url: string }[];
  command: string | null;
}

export const outsideEnv: Record<string, string>;
export function outsideQuestion(what: string): CommandQuestion;
export function createSearchHost(options: {
  dir: string;
  script: string;
  sandboxed: boolean;
  ask: (event: unknown, question: CommandQuestion) => Promise<boolean>;
  onChange?: (status: SearchHostStatus) => void;
  unusedMs?: number;
  lookMs?: number;
  waitMs?: number;
}): {
  status(): Promise<SearchHostStatus>;
  setOn(event: unknown, plugin: string, name: string, on: boolean): Promise<SearchHostStatus>;
  start(plugin: string): Promise<void>;
  address(plugin: string): Promise<string>;
  update(plugin: string): Promise<void>;
  again(plugin: string): Promise<void>;
  remove(event: unknown): Promise<void>;
  drop(event: unknown, plugin: string): Promise<void>;
  stop(): Promise<unknown>;
};
