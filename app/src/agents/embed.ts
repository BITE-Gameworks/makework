// Optional meaning-based search for the workspace index, with an embedding model from core/ai (the agent's own, else
// the Embeddings role). Vectors are kept in memory on this device only and made again when an entry changes. Without
// an embedding model the index uses keywords and tags alone.
import type { LibraryEntry } from "../plugins/types";
import { aiEmbed, type AiTarget } from "../core/ai";

const batch = 32;
const maxEntries = 800;
const cache = new Map<string, number[]>();

export function cosine(a: number[], b: number[]): number {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

const textOf = (e: LibraryEntry) => `${e.title}. ${e.summary} ${e.tags.join(" ")}`;
const keyOf = (e: LibraryEntry) => `${e.ref}|${textOf(e)}`;

// How close each entry is to the query (0 to 1), for the newest entries up to a limit. Empty without an embedding model.
export async function similarities(ai: AiTarget, entries: LibraryEntry[], query: string): Promise<Map<LibraryEntry, number>> {
  const result = new Map<LibraryEntry, number>();
  try {
    const some = entries.slice(-maxEntries);
    const missing = some.filter((e) => !cache.has(keyOf(e)));
    for (let i = 0; i < missing.length; i += batch) {
      const part = missing.slice(i, i + batch);
      (await aiEmbed(ai, part.map(textOf))).forEach((vector, j) => cache.set(keyOf(part[j]), vector));
    }
    const [q] = await aiEmbed(ai, [query]);
    for (const e of some) result.set(e, Math.max(0, cosine(q, cache.get(keyOf(e)) ?? [])));
  } catch { /* keywords only */ }
  return result;
}
