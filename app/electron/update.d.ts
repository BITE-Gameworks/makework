// Types for electron/update.js (the main process runs it as plain JavaScript).
export type InstallKind = "nsis" | "appimage" | "deb" | "rpm";
export function installKind(options?: { platform?: string; env?: Record<string, string | undefined>; exe?: string;
  owner?: (file: string) => Promise<InstallKind | null> }): Promise<InstallKind | null>;
export function assetName(kind: string, version: string): string | null;
export function download(options: { version: string; name: string; fetch: typeof fetch; onProgress?: (progress: { done: number; total: number }) => void; signal?: AbortSignal }): Promise<string>;
export function install(kind: string, file: string, options?: { env?: Record<string, string | undefined> }):
  Promise<{ onQuit?: () => void; relaunch: boolean; execPath?: string }>;
