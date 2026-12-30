// fetch for model servers and AI Nodes, which are often plain http on the local network. The desktop app's page is a
// secure origin and Chromium blocks such requests from it, so they go through the desktop app (electron/aiNode.js).
// localhost needs no help, and the web app can't reach the local network over http at all.
import { desktop } from "./desktop";

const sameComputer = new Set(["localhost", "127.0.0.1", "[::1]"]);

// An IP address of this computer or a local network.
export function isPrivate(address: string): boolean {
  if (address.includes(":")) return /^(::1$|f[cd]|fe80)/i.test(address);
  const [a, b] = address.split(".").map(Number);
  return a === 10 || a === 127 || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b < 128) || (a === 169 && b === 254);
}

// Whether a server is on this computer or the local network, by its address.
export function isNearby(address: string): boolean {
  try {
    const host = new URL(address).hostname.replace(/^\[|\]$/g, "");
    return /^[\d.]+$|:/.test(host) ? isPrivate(host) : host.endsWith(".local") || !host.includes(".");
  } catch {
    return false;
  }
}

export function needsRelay(address: string): boolean {
  try {
    const url = new URL(address);
    return url.protocol === "http:" && !sameComputer.has(url.hostname) && !!desktop?.localFetch;
  } catch {
    return false;
  }
}

export async function localFetch(address: string, init: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal } = {}): Promise<Response> {
  const relay = desktop?.localFetch;
  if (!relay || !needsRelay(address)) return fetch(address, init);
  init.signal?.throwIfAborted();
  const id = crypto.randomUUID();
  const stop = () => void relay.stop(id);
  init.signal?.addEventListener("abort", stop, { once: true });
  try {
    const answer = relay.send(id, address, { method: init.method, headers: init.headers, body: init.body });
    const stopped = new Promise<never>((_, reject) => init.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true }));
    const { status, type, body } = await Promise.race([answer, stopped]);
    return new Response(status === 204 ? null : body, { status, headers: { "Content-Type": type } });
  } finally {
    init.signal?.removeEventListener("abort", stop);
  }
}
