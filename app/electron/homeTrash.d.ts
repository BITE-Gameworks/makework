// Types for electron/homeTrash.js, which the main process runs as plain JavaScript (only what tests use).
export function homeTrash(file: string, home?: string, now?: Date): Promise<string>;
