// Types for electron/nodeStatus.js, which the main process and the node run as plain JavaScript.
export const statusRewriteMs: number;
export function nodeRuns(status: { pid?: number; at?: number } | null, now?: number, upMs?: number): boolean;
