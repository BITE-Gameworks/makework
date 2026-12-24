// Types for the parts of electron/sharedBrowser.js that tests use.
export function allowSharedBrowser(contents: unknown): void;
export function checkPrivateRequest(details: { url: string; resourceType?: string; webContents?: unknown }, callback: (answer: { cancel?: boolean; redirectURL?: string }) => void): Promise<void>;
export function pressOf(input: { control: boolean; meta: boolean; alt: boolean; shift: boolean; key: string }): string;
