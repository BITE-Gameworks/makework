// Types for electron/cHeaders.js, which the main process runs as plain JavaScript.
import type { ChildProcess, SpawnOptions } from "node:child_process";
import type { createDownloads } from "./lspInstall.js";

// One file of a package, as conda-forge lists it (only what is used).
interface CondaFile { version: string; basename: string; sha256: string; labels?: string[]; attrs?: { build_number?: number } }
interface Setup { env: Record<string, string>; target: string | undefined; offer: { from: string; c: boolean } | null }

export const headersId: string;
export function libcxxFor<T extends CondaFile>(files: T[], major: number): T | null;
export function createCHeaders<Clangd>(deps: ReturnType<typeof createDownloads> & {
  baseDir: string;
  start: (clangd: Clangd, args: string[], options: SpawnOptions) => ChildProcess;
}): {
  source(clangd: Clangd): Promise<string | null>;
  install(clangd: Clangd): Promise<void>;
  installing(): boolean;
  uninstall(): Promise<void>;
  size(): Promise<number | null>;
  setup(clangd: Clangd, inherits: boolean, linked?: string[]): Promise<Setup>;
};
