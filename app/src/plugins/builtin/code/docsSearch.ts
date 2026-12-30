// One search for documentation: in the connected Write channels, and on the web when they say too little. What is found
// is cut into short passages, the best ones first. A coding agent asks for what it is after, with the places it may read
// (agentDocs.ts); the code view only takes pages of the web from here (webShelf.ts).
import { ShownError } from "../../../api/client";
import { createSlices } from "../../../core/breathe";
import { bestFirst, countWords, rankWords } from "../../../core/textRank";
import { webRead, webSearch } from "../../../core/webSearch";
import { withoutAddresses } from "../../../markdown/plain";
import type { ReferenceHit, ReferenceText } from "../../types";
import { itemKey } from "./docsChoice";
import { kept } from "./docsBuffer";
import { markdownPassages, webPassages } from "./docsCut";
import type { Passage } from "./docsPassages";
import type { WantedDocs } from "./docsWanted";

const mostFound = 8;
// Of one page, while others have something too: a long page about another thing of that name would take all the places.
const mostOfPage = 3;
const itemsRead = 4;
const pagesRead = 4;
// The channels say enough when so much of what is looked for is in their best passages.
const enoughWords = 2 / 3;
const bestLookedAt = 3;

export interface WrittenDocs {
  channel: number;
  search(words: readonly string[]): Promise<ReferenceHit[]>;
  read(item: string): Promise<ReferenceText | null>;
}

export interface DocsPlaces {
  workspaceId: string;
  written: readonly WrittenDocs[];
  // Whether it may be asked on the web.
  web: boolean;
  signal?: AbortSignal;
}

function best(passages: readonly Passage[], words: readonly string[]): Passage[] {
  const wanted = rankWords(words);
  const ranked = bestFirst(passages, passages.map(({ from, text }) => countWords(wanted, from, text)), passages.length);
  const taken = new Map<string | undefined, number>();
  const first: Passage[] = [], more: Passage[] = [];
  for (const passage of ranked) {
    const page = passage.at ? itemKey(passage.at) : passage.web;
    const before = taken.get(page) ?? 0;
    taken.set(page, before + 1);
    (before < mostOfPage ? first : more).push(passage);
  }
  return [...first, ...more].slice(0, mostFound);
}

// What can't be read now, such as a saved site no member online has, is left out.
async function inChannels({ words }: WantedDocs, { written, signal }: DocsPlaces): Promise<Passage[]> {
  const slices = createSlices();
  const found: Passage[] = [];
  for (const { channel, search, read } of written) {
    const hits = await search(words).catch(() => []);
    for (const { id } of hits.slice(0, itemsRead)) {
      signal?.throwIfAborted();
      const page = await read(id).catch(() => null);
      if (page) found.push(...markdownPassages({ ...page, text: withoutAddresses(page.text) }, channel, id));
      if (slices.due()) await slices.rest();
    }
  }
  return best(found, words);
}

function saysEnough(passages: readonly Passage[], words: readonly string[]): boolean {
  const wanted = rankWords(words);
  const counts = passages.slice(0, bestLookedAt).map(({ from, text }) => countWords(wanted, from, text));
  const found = wanted.filter((_, w) => counts.some(({ titled, times }) => titled[w] || times[w] > 0));
  return passages.length > 0 && found.length >= wanted.length * enoughWords;
}

// A page the web search found, best first. Its text is read by itself (readWebPage).
export interface WebPage { title: string; url: string }

export async function findWebPages({ query, words }: WantedDocs, workspaceId: string, signal?: AbortSignal): Promise<WebPage[]> {
  const wanted = rankWords(words);
  return kept("search", query.toLowerCase(), async () => {
    const { results } = await webSearch({ query: `${query} documentation` }, workspaceId, signal);
    // Search sites that take the app for a bot answer with pages about something else, which aren't worth reading.
    const fitting = results.filter(({ title, url, snippet }) => {
      const { titled, times } = countWords(wanted, `${title} ${url}`, snippet);
      return titled.some(Boolean) || times.some(Boolean);
    });
    // Not kept: it may be found another time.
    if (!fitting.length) throw new ShownError(`The web search found nothing about "${query}".`);
    return fitting.slice(0, pagesRead).map(({ title, url }) => ({ title, url }));
  });
}

// "" for a page that can't be read.
export const readWebPage = (url: string, workspaceId: string, signal?: AbortSignal): Promise<string> => kept("page", url, async () => {
  const page = await webRead(url, workspaceId, signal, true);
  if (!page.text.trim()) throw new ShownError("The page has no text.");
  return page.text;
}).catch(() => "");

async function onWeb(wanted: WantedDocs, { workspaceId, signal }: DocsPlaces): Promise<Passage[]> {
  const pages = await findWebPages(wanted, workspaceId, signal);
  signal?.throwIfAborted();
  const passages = await Promise.all(pages.map(async ({ title, url }) => webPassages(title, url, await readWebPage(url, workspaceId, signal))));
  signal?.throwIfAborted();
  return best(passages.flat(), wanted.words);
}

// `problem`: why the web couldn't be asked.
export interface FoundDocs { passages: Passage[]; problem?: string }

export async function searchDocs(wanted: WantedDocs, places: DocsPlaces): Promise<FoundDocs> {
  const written = await inChannels(wanted, places);
  if (!places.web || saysEnough(written, wanted.words)) return { passages: written };
  try {
    return { passages: best([...written, ...await onWeb(wanted, places)], wanted.words) };
  } catch (e) {
    places.signal?.throwIfAborted();
    return { passages: written, problem: e instanceof Error ? e.message : String(e) };
  }
}
