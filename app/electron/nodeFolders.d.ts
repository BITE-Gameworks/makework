// Types for electron/nodeFolders.js, which the main process runs as plain JavaScript.
export type NodeKind = "ai" | "node";
export const nodeKinds: Record<NodeKind, { folder: string; data: string; usual(): string }>;
export function mountPoints(text: string): string[];
export function listDrives(): Promise<{ path: string; name: string; free: number | null }[]>;
export function copyFolder(from: string, to: string, onProgress?: (done: number, total: number) => void): Promise<void>;
export interface NodeFolders {
  get(kind: NodeKind): Promise<{ dir: string; chosen: boolean; marker: string }>;
  here(kind: NodeKind): Promise<boolean>;
  note(key: string, value: unknown): Promise<void>;
  noted(key: string): Promise<unknown>;
  moveTo(kind: NodeKind, parent: string | null, onProgress?: (done: number, total: number) => void): Promise<{ moved: boolean; found: boolean }>;
}
export function createNodeFolders(file: string): NodeFolders;
