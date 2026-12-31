type App = { relaunch(options: { args: string[] }): void; once(event: "quit", listener: () => void): unknown; exit(code: number): void };
type Options = { env?: Record<string, string | undefined>; start?: (file: string, args: string[]) => void };
export function forgetOtherAppImage(options?: { env?: Record<string, string | undefined>; exe?: string }): void;
export function startAfterExit(file: string, args: string[], pid?: number): void;
export function relaunch(app: App, args: string[], options?: Options): void;
export function restartNow(app: App, args: string[], options?: Options): void;
