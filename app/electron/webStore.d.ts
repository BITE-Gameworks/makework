// Types for electron/webStore.js, which the main process runs as plain JavaScript.
import type { EventEmitter } from "node:events";

// What downloadCrx uses of Electron's `net`.
export interface StoreNet {
  request(options: { url: string; redirect: "manual" }): EventEmitter & { followRedirect(): void; abort(): void; end(): void };
}
export function extensionIdOf(key: Uint8Array): string;
export function readCrx(bytes: Uint8Array, id: string): { zip: Uint8Array; key: Uint8Array };
export function downloadCrx(net: StoreNet, id: string, chromeVersion: string): Promise<Buffer>;
