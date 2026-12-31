// Types for electron/codeFolders.js, which the main process runs as plain JavaScript (only what tests use).
type At = string[] | number;
interface ChannelPlace { workspaceId: string; channelId: number }
interface Place { path: string; name: string; shown: string; gone: boolean }

export interface CodeFolders {
  folder(workspaceId: string, channelId: number): string | null;
  openFolders(): string[];
  channelsWith(folder: string): ChannelPlace[];
  openFiles(place: ChannelPlace | null): { id: number; path: string }[];
  moveDrafts(from: ChannelPlace, to: ChannelPlace): Promise<void>;
  opened(workspaceId: string, channelId: number): Promise<{ folder: Place | null; files: (Place & { id: number })[] }>;
  openFolder(workspaceId: string, channelId: number, picked: string): Promise<void>;
  closeFolder(workspaceId: string, channelId: number): Promise<void>;
  openFile(workspaceId: string, channelId: number, picked: string): Promise<At>;
  closeFile(workspaceId: string, channelId: number, id: number): Promise<void>;
  list(workspaceId: string, channelId: number, folders: string[][]): Promise<({ name: string; dir: boolean }[] | null)[]>;
  files(workspaceId: string, channelId: number): Promise<string[][]>;
  readText(workspaceId: string, channelId: number, at: At): Promise<{ text: string; version: string; readOnly: string | null } | null>;
  readBytes(workspaceId: string, channelId: number, at: At): Promise<Uint8Array | null>;
  writeText(workspaceId: string, channelId: number, at: At, text: string, options?: { version?: string | null; force?: boolean }): Promise<{ saved: true; version: string } | { saved: false; reason: "changed" | "gone" }>;
  create(workspaceId: string, channelId: number, segments: string[], dir: boolean): Promise<void>;
  move(workspaceId: string, channelId: number, from: string[], to: string[]): Promise<void>;
  copy(workspaceId: string, channelId: number, from: string[], to: string[]): Promise<void>;
  trash(workspaceId: string, channelId: number, segments: string[]): Promise<void>;
  drafts(workspaceId: string, channelId: number): Promise<{ at: At; text: string; version: string | null }[]>;
  saveDraft(workspaceId: string, channelId: number, at: At, text: string, version: string | null): Promise<void>;
  dropDraft(workspaceId: string, channelId: number, at: At): Promise<void>;
}

export function createCodeFolders(deps: {
  file: string;
  draftsDir: string;
  trash: (path: string) => Promise<void>;
  git: (cwd: string, args: string[]) => Promise<string>;
  refuse?: (path: string) => string | null;
  shown?: (path: string) => Promise<string>;
}): CodeFolders;
