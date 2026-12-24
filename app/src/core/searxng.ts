// SearXNG's search API (https://docs.searxng.org/dev/search_api.html), as the AI Node's container and people's own
// servers answer it.
import { readSearchReply, type SearchQuery, type SearchReply } from "./searchResults";
import { trimEnd } from "./text";

export type SafeSearch = 0 | 1 | 2;

// For one of our own on this computer: SearXNG notes each request without it as a misconfigured proxy.
export const fromHere = { "X-Real-IP": "127.0.0.1" };

// `safeSearch` missing: as the server is set.
export function searxngAddress(server: string, query: SearchQuery, safeSearch?: SafeSearch): string {
  const url = new URL(`${trimEnd(server, "/")}/search`);
  const params: Record<string, string | undefined> = {
    q: query.query, format: "json", categories: query.category, time_range: query.time, language: query.language,
    pageno: query.page ? String(query.page) : undefined, safesearch: safeSearch === undefined ? undefined : String(safeSearch),
  };
  for (const [key, value] of Object.entries(params)) if (value !== undefined) url.searchParams.set(key, value);
  return url.href;
}

// Its answer. Answers were plain text before 2024 and are objects since.
export async function searxngReply(response: Response): Promise<SearchReply> {
  if (response.status === 403) throw new Error("SearXNG refused: add json to search.formats in its settings.yml.");
  if (response.status === 429) throw new Error("SearXNG has too many requests: wait a moment.");
  if (!response.ok) throw new Error(`SearXNG answered ${response.status}.`);
  const found = await response.json().catch(() => null) as { results?: Record<string, unknown>[]; answers?: unknown[]; suggestions?: unknown[]; unresponsive_engines?: unknown[] } | null;
  if (!found || !Array.isArray(found.results)) throw new Error("That address didn't answer as SearXNG does.");
  if (!found.results.length && !found.answers?.length && found.unresponsive_engines?.length) throw new Error("The search sites didn't answer SearXNG. Try again in a while.");
  return readSearchReply({
    results: found.results.map((r) => ({ title: r.title, url: r.url, snippet: r.content, published: r.publishedDate, image: r.img_src })),
    answers: (found.answers ?? []).map((a) => (typeof a === "string" ? a : (a as { answer?: unknown } | null)?.answer)),
    suggestions: found.suggestions,
  });
}
