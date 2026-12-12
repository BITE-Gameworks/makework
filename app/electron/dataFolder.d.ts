// Types for electron/dataFolder.js, which the main process and the nodes run as plain JavaScript.
export function reachable(file: string): Promise<boolean>;
export function watchReachable(file: string, options: { onLost?: () => void; onBack?: () => void; everyMs?: number; here?: boolean }): () => void;
