// Types for electron/codeLibraries.js, which the main process runs as plain JavaScript.
import type { LinkedLibraries } from "../src/core/desktopTypes";

// What a language's tools are told of its linked libraries.
interface Told {
  env: Record<string, string>;
  settings?: Record<string, Record<string, unknown>>;
  // C and C++: the header folders. C#: the .dll files a project can name.
  headers?: string[];
  references?: string[];
}

export function typedPath(typed: unknown, home?: string): string;
export function libraryName(root: string, home?: string): string;
export function pathVariables(lists: Record<string, string[]>, inherits: boolean, separator?: string): Record<string, string>;
export function msbuildText(text: string): string;
export function msbuildXml(text: string): string;
export function csharpTargets(folders: string[]): string;
export function createCodeLibraries(options?: { file?: string | null; hostHas?: ((places: string[]) => Promise<string | null>) | null; home?: string }): {
  has(language: string): boolean;
  check(language: string, typed: unknown): Promise<string>;
  link(language: string, root: string): Promise<void>;
  unlink(language: string, root: string): Promise<void>;
  list(language: string): Promise<Omit<LinkedLibraries["linked"][number], "shown">[]>;
  tell(language: string, inherits: boolean): Promise<Told>;
  variables(inherits: boolean): Promise<Record<string, string>>;
  standardRemoved(language: string): boolean;
  setStandardRemoved(language: string, removed: boolean): Promise<void>;
};
