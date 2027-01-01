// Types for electron/codeEditors.js, which the main process runs as plain JavaScript.
import type { CodeRequest } from "./codeArgs.js";
import type { CodeFolders } from "./codeFolders.js";

export interface EditorWindow { id: number; show(): void; tell(): void; close(): void }
export interface CodeEditors {
  open(request: CodeRequest): Promise<void>;
  has(id: number): boolean;
  places(): { workspaceId: string; channelId: number }[];
  closed(id: number): void;
  pickedFolder(id: number, folder: string): Promise<void>;
  closedFolder(id: number): void;
  state(id: number): Promise<{ project: { key: string; name: string; shown: string } | null; openIn: { workspaceId: string; channelId: number }[] }>;
  connect(id: number, workspaceId: string, channelId: number): Promise<void>;
  take(id: number, workspaceId: string, channelId: number): Promise<{ files: { at: string[] | number; line?: number; column?: number }[]; problems: string[] }>;
}
export function projectOf(file: string, home: string): Promise<string | null>;
export function createCodeEditors(deps: {
  folders: CodeFolders;
  openWindow(editor: { folder: string | null }): EditorWindow;
  home: string;
  refuse?: (path: string) => string | null;
  shown?: (path: string) => Promise<string>;
  letGo?: (place: { workspaceId: string; channelId: number }, id: number) => Promise<void>;
}): CodeEditors;
