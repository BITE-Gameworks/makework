// Types for the parts of electron/background.js that tests use.
export function applyGpuChoice(commandLine: { hasSwitch(name: string): boolean; getSwitchValue(name: string): string; appendSwitch(name: string): void }): void;
export function needsXWayland(): boolean;
export function windowsSeeThrough(): boolean;
