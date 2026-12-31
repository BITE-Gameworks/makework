// Types for electron/spareCore.js, which the main process runs as plain JavaScript.
export function coresToUse(system?: { platform?: string; read?: (file: string) => string }): string | null;
export function onCores(cores: string | null, program: string, args: string[]): { program: string; args: string[] };
export function yieldToApp(pid: number | undefined, system?: { platform?: string; setPriority?: (pid: number, priority: number) => void }): void;
