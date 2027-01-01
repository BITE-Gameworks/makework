// Types for electron/lspInstall.js, which the main process runs as plain JavaScript.
type FetchLike = (url: string, init?: RequestInit) => Promise<Pick<Response, "ok" | "status" | "url" | "json" | "arrayBuffer">>;
// A server's file to download by hand, and the page it is on.
export interface ManualDownload { file: string; page: string }
export const oldestDotnet: number;
export const neededSdk: string;
export const sdkPage: string;
export function newestSdk(sdkList: string): { major: number; root: string } | null;
export function csharpLsVersion(sdkList: string): string | null;
export function programSystems(data: Uint8Array): string[];
export function createDownloads(fetch?: FetchLike): {
  get(url: string, headers?: Record<string, string>): ReturnType<FetchLike>;
  download(url: string): Promise<Uint8Array>;
};
export function createLspInstaller(deps: {
  baseDir: string;
  findTool: (name: string) => Promise<string | null>;
  run: (file: string, args: string[], env?: Record<string, string>) => Promise<string>;
  sandboxed?: () => Promise<boolean>;
  fetch?: FetchLike;
}): {
  installed(id: string): [string, string[], Record<string, string>] | null;
  list(): Promise<{ id: string; from: string | null; manual: ManualDownload | null; installing: boolean; size: number | null }[]>;
  uninstall(id: string): Promise<void>;
  source(id: string): string | null;
  manual(id: string): ManualDownload | null;
  install(id: string): Promise<void>;
  importFile(id: string, file: string): Promise<void>;
};
