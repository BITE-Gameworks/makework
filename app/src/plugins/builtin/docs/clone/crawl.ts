// Goes through a site's pages from one address on, following the links each page gives. It knows nothing of HTML: `take`
// keeps a page and names its links, so what is read and kept is the caller's.
import { inArea, pageKey, type Area } from "./scope";

export interface FetchedPage { url: string; html: string; type?: string }

export interface CrawlOptions {
  start: FetchedPage;
  area: Area;
  // Only the start page.
  alone?: boolean;
  // Most pages to take.
  limit: number;
  fetch(address: string): Promise<FetchedPage>;
  // Keeps the page; the addresses it links to, in the order they are in.
  take(page: FetchedPage, key: string): Promise<string[]>;
  // Addresses from elsewhere (a sitemap), asked for once the links lead nowhere new.
  more?(): Promise<string[]>;
  allows?(address: string): boolean;
  // Whether there is room for more pages.
  full?(): boolean;
  atOnce?: number;
  // Between two pages, as the site asks for; then they are read one at a time.
  delayMs?: number;
  signal?: AbortSignal;
  onProgress?(taken: number, known: number): void;
  wait?(ms: number): Promise<void>;
}

export interface Crawled {
  taken: number;
  failed: number;
  // Pages the site asks programs not to read.
  refused: number;
  // Pages known of and left out for the limits.
  left: number;
  // Pages that led to another one, by their keys.
  moved: Map<string, string>;
}

const usualAtOnce = 4;
const mostTries = 4;
const firstPauseMs = 5000;
const longestPauseMs = 60_000;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const isBusy = (e: unknown) => /answered (429|503)/.test(e instanceof Error ? e.message : String(e));
// The site said no, which asking again won't change.
const isRefusal = (e: unknown) => /answered 4\d\d|That is not a/.test(e instanceof Error ? e.message : String(e));

export async function crawl(options: CrawlOptions): Promise<Crawled> {
  const { area, limit, signal } = options;
  const wait = options.wait ?? sleep;
  const allows = options.allows ?? (() => true);
  let atOnce = options.delayMs ? 1 : options.atOnce ?? usualAtOnce;
  let pauseMs = 0;
  let paused: Promise<void> | null = null;
  const queue: { address: string; key: string; tries: number }[] = [];
  const known = new Set<string>();
  const taken = new Set<string>();
  const moved = new Map<string, string>();
  let failed = 0;
  let refused = 0;
  let running = 0;

  const add = (addresses: readonly string[]) => {
    if (options.alone) return;
    for (const address of addresses) {
      const key = pageKey(address);
      if (key === null || known.has(key) || !inArea(area, address)) continue;
      known.add(key);
      if (allows(address)) queue.push({ address: address.split("#")[0], key, tries: 0 });
      else refused++;
    }
  };
  const report = () => options.onProgress?.(taken.size, taken.size + running + queue.length);
  const keep = async (page: FetchedPage, key: string) => {
    taken.add(key);
    known.add(key);
    add(await options.take(page, key));
    report();
  };
  const hasRoom = () => taken.size + running < limit && !options.full?.();

  const one = async (item: (typeof queue)[number]) => {
    try {
      const page = await options.fetch(item.address);
      signal?.throwIfAborted();
      const key = pageKey(page.url) ?? item.key;
      if (key !== item.key) moved.set(item.key, key);
      if (taken.has(key) || !inArea(area, page.url)) return;
      await keep(page, key);
    } catch (e) {
      signal?.throwIfAborted();
      item.tries++;
      if (item.tries >= mostTries || isRefusal(e) && !isBusy(e)) {
        failed++;
        return;
      }
      queue.unshift(item);
      if (!isBusy(e)) return;
      atOnce = 1;
      pauseMs = Math.min(longestPauseMs, pauseMs ? pauseMs * 2 : firstPauseMs);
      paused ??= wait(pauseMs).then(() => { paused = null; });
    }
  };

  // Every worker takes the next page as soon as it is done with one, so a slow page holds up no other.
  const worker = async (n: number) => {
    for (;;) {
      signal?.throwIfAborted();
      if (paused) await paused;
      if (n >= atOnce || !hasRoom()) return;
      const item = queue.shift();
      if (!item) return;
      running++;
      try {
        await one(item);
      } finally {
        running--;
      }
      if (options.delayMs) await wait(options.delayMs);
      wake();
    }
  };
  let working: Promise<unknown>[] = [];
  let problem: unknown;
  // Workers that ran out of pages start again when another one finds some.
  const active = new Set<number>();
  const wake = () => {
    if (problem) return;
    for (let n = 0; n < atOnce && active.size < queue.length + running; n++) {
      if (active.has(n)) continue;
      active.add(n);
      working.push(worker(n).catch((e: unknown) => { problem ??= e; }).finally(() => active.delete(n)));
    }
  };
  const settle = async () => {
    wake();
    while (working.length) {
      const batch = working;
      working = [];
      await Promise.all(batch);
      if (problem) throw problem;
      if (queue.length && hasRoom()) wake();
    }
  };

  await keep(options.start, pageKey(options.start.url) ?? options.start.url);
  await settle();
  if (options.more && !options.alone && hasRoom()) {
    add(await options.more());
    report();
    await settle();
  }
  signal?.throwIfAborted();
  return { taken: taken.size, failed, refused, left: queue.length, moved };
}
