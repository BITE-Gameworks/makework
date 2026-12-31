// Types for electron/codeArgs.js, which the main process runs as plain JavaScript.
export interface CodePath { path: string; line?: number; column?: number }
export interface CodeRequest { paths: CodePath[] }
export const codeArg: string;
export function splitArgs(argv: string[], defaultApp?: boolean): { own: string[]; toOpen: string[] };
export function codeRequest(argv: string[], cwd: string, options?: {
  paths?: typeof import("node:path"); exists?: (path: string) => boolean; defaultApp?: boolean;
}): CodeRequest | null;
