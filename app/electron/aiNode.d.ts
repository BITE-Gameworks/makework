// Types for electron/aiNode.js, which the main process runs as plain JavaScript.
export const aiServiceType: string;
export function aiModelsFolder(dir: string): Promise<string>;
export function localAiNode(dir?: string): Promise<{ url: string; name: string; token: string | null } | null>;
export function findAiNodes(): Promise<{ url: string; name: string }[]>;
export function isLocalAddress(address: string): boolean;
export function localFetch(id: string, address: string, init?: { method?: string; headers?: Record<string, string>; body?: string }):
  Promise<{ status: number; type: string; body: string }>;
export function stopLocalFetch(id: string): void;
