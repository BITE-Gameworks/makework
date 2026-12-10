// fetch for model servers and AI Nodes, which are often plain http on the local network. The desktop app's page is a
// secure origin and Chromium blocks such requests from it, so they go through the desktop app (electron/aiNode.js).
// localhost needs no help, and the web app can't reach the local network over http at all.
import { desktop } from "./desktop";

const sameComputer = new Set(["localhost", "127.0.0.1", "[::1]"]);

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
