// Types for the parts of electron/background.js that tests use.
export function applyGpuChoice(commandLine: { hasSwitch(name: string): boolean; getSwitchValue(name: string): string; appendSwitch(name: string): void }): void;
export function needsKdeRule(): boolean;
export function needsXWayland(): boolean;
export function windowsSeeThrough(): boolean;
export interface TrayMenuItem { label?: string; type?: "separator"; enabled?: boolean; click?: () => void }
export function trayMenu(
  status: { inCall: boolean; muted: boolean; update: string | null; updateProgress: number | null }, lines: string[],
  actions: { open(): void; restart(): void; quit(): void; act(action: string): void },
): TrayMenuItem[];
