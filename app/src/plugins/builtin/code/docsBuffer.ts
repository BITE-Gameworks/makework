// What the AI's own search for documentation found on the web, kept on this device (docsSearch.ts): found addresses and the
// text of pages. And which passages the model said help with what (docsAudit.ts), by what tells their texts apart, never the
// text of a channel: that is read where it is. On disk through the Cache API, so it survives a restart and works offline;
// only for this session where there is none.

const cacheName = "mw-found-docs";
const address = "https://docs.makework.invalid/";
// Pages have 60,000 characters at most (core/searchResults.ts), so this stays under about 30 MB.
export const mostKept = 500;
export const freshMs = 7 * 24 * 60 * 60_000;

export type Kind = "search" | "page" | "check";
interface Kept { value: unknown; at: number }

const keyOf = (kind: Kind, name: string) => `${address}${kind}/${encodeURIComponent(name)}`;

// What this session used, the last used at the end.
const used = new Map<string, Kept>();
function use(key: string, kept: Kept): void {
  used.delete(key);
  used.set(key, kept);
  if (used.size > mostKept) used.delete(used.keys().next().value!);
}

async function openCache(): Promise<Cache | null> {
  try {
    return typeof caches === "undefined" ? null : await caches.open(cacheName);
  } catch {
    return null;
  }
}

// Written at the end of the cache's order, so what wasn't used for the longest time is at its start.
async function write(key: string, kept: Kept): Promise<void> {
  const cache = await openCache();
  if (!cache) return;
  try {
    const text = JSON.stringify(kept);
    await cache.put(key, new Response(text, { headers: { "Content-Type": "application/json", "X-Size": String(new TextEncoder().encode(text).length) } }));
    const keys = await cache.keys();
    for (const old of keys.slice(0, Math.max(0, keys.length - mostKept))) await cache.delete(old);
  } catch {
    // Kept for this session only.
  }
}

async function read(key: string): Promise<Kept | undefined> {
  const known = used.get(key);
  if (known) {
    use(key, known);
    return known;
  }
  const kept = await (await openCache())?.match(key).then((response) => response?.json() as Promise<Kept> | undefined).catch(() => undefined);
  if (typeof kept?.at !== "number") return undefined;
  use(key, kept);
  void write(key, kept);
  return kept;
}

export async function keep(kind: Kind, name: string, value: unknown): Promise<void> {
  const key = keyOf(kind, name), kept = { value, at: Date.now() };
  use(key, kept);
  await write(key, kept);
}

// What is kept under a name, however old.
export const lookUp = async <T>(kind: Kind, name: string): Promise<T | undefined> => (await read(keyOf(kind, name)))?.value as T | undefined;

// What is kept under a name, else what `get` gives, which is kept from then on. An old copy is replaced, and used when that
// fails, as without a connection.
export async function kept<T>(kind: Kind, name: string, get: () => Promise<T>): Promise<T> {
  const known = await read(keyOf(kind, name));
  if (known && Date.now() - known.at < freshMs) return known.value as T;
  try {
    const value = await get();
    await keep(kind, name, value);
    return value;
  } catch (e) {
    if (known) return known.value as T;
    throw e;
  }
}

export interface BufferSize { pages: number; bytes: number }

export async function bufferSize(): Promise<BufferSize> {
  const cache = await openCache();
  const [keys, responses] = await Promise.all([cache?.keys(), cache?.matchAll()]).catch(() => []);
  if (keys && responses) return {
    pages: keys.filter(({ url }) => url.startsWith(`${address}page/`)).length,
    bytes: responses.reduce((sum, { headers }) => sum + (Number(headers.get("X-Size")) || 0), 0),
  };
  return { pages: [...used.keys()].filter((key) => key.startsWith(`${address}page/`)).length, bytes: [...used.values()].reduce((sum, { value }) => sum + JSON.stringify(value).length, 0) };
}

export async function clearBuffer(): Promise<void> {
  used.clear();
  if (typeof caches !== "undefined") await caches.delete(cacheName).catch(() => false);
}
