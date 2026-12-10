// Types for electron/mdns.js, which the main process runs as plain JavaScript and the AI Node bundles.
export interface MdnsRecord { name: string; type: number; data: string | Record<string, string> | null }
export function parseMessage(message: Buffer): { response: boolean; asked: { name: string; type: number }[]; records: MdnsRecord[] };
export function question(type: string): Buffer;
export function answer(type: string, instance: string, fields: Record<string, string>, ttl?: number): Buffer;
export function announce(options: { type: string; instance: string; fields: Record<string, string> }): { stop: () => void };
export function browse(type: string, timeoutMs?: number): Promise<{ instance: string; address: string; fields: Record<string, string> }[]>;
