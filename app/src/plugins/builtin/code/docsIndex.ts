// The documentation a code channel can use, as a tree to look words up in (docs/ai.md): words lead to the pages that have
// them, and a page is read and opened into its passages only when it is looked into. Made in the background and kept in
// memory without the texts, so a look takes milliseconds and each suggestion can have one of its own (docsFocus.ts).
import { createSlices } from "../../../core/breathe";
import { compareText } from "../../../core/text";
import { nameWords, namePattern, type NameWords } from "../../../core/textRank";
import { withoutAddresses } from "../../../markdown/plain";
import type { ReferenceText } from "../../types";
import { definitions, markdownPassages, webPassages } from "./docsCut";
import type { Passage } from "./docsPassages";

// `channel`: missing for a page of the web, which goes by its address.
export interface PagePlace { channel?: number; item: string }
// `site`: what its site goes by.
export interface DocsPage extends PagePlace { title: string; site: ReadonlySet<string> }
export type ReadPage = (page: PagePlace) => Promise<ReferenceText | null>;

// Characters of a page that count. One this long is made by a program.
const mostText = 120_000;
// A page's part in a word: how often its text has it, up to this many times, and whether its title or a heading does,
// packed into one number with the page's place on the shelf, as a large site has a million of them.
const mostTimes = 31;
const inTitle = 32;
// Or defines it, which its page does under no heading of its own.
const inHeading = 64;
const perPage = 128;

// `titled`, `named`: pages with it in their title, and in their title or a heading.
interface Word { entries: number[]; titled: number; named: number }
interface Name { word: string; written: string }

// Pages that change together: a channel's own, those of one saved site, or what the web has for a file.
export interface Shelf {
  from: "channel" | "site" | "web";
  pages: readonly DocsPage[];
  words: ReadonlyMap<string, Word>;
  // The words of titles and headings in order, to find one by how it begins.
  names: readonly Name[];
  // Names run together from two that are there by themselves: "labelsize" of "label" and "size".
  compounds: ReadonlyMap<string, readonly string[]>;
}

const headings = /^ {0,3}#{1,6}[ \t]+(.+)$/gm;

type Split = (text: string) => Generator<NameWords & { written: string }>;

// Most names come again and again, so each is taken apart once.
function createSplitter(): Split {
  const known = new Map<string, NameWords & { written: string } | null>();
  return function* split(text) {
    for (const [written] of text.matchAll(namePattern)) {
      let words = known.get(written);
      if (words === undefined) {
        const found = nameWords(written);
        known.set(written, (words = found && { ...found, written }));
      }
      if (words) yield words;
    }
  };
}

const wordsOf = ({ whole, parts }: NameWords): readonly string[] => (parts.includes(whole) ? parts : [...parts, whole]);

function countPage({ title, text }: ReferenceText, split: Split, spelled: Map<string, string>): Map<string, number> {
  const found = new Map<string, number>();
  for (const name of split(text)) for (const word of wordsOf(name)) {
    const entry = found.get(word) ?? 0;
    if (entry < mostTimes) found.set(word, entry + 1);
  }
  const mark = (part: string, place: number) => {
    for (const name of split(part)) {
      for (const word of wordsOf(name)) found.set(word, (found.get(word) ?? 0) | place);
      if (!spelled.has(name.whole)) spelled.set(name.whole, name.written);
    }
  };
  for (const names of [headings, definitions]) for (const [, name] of text.matchAll(names)) mark(name, inHeading);
  mark(title, inTitle);
  return found;
}

const readable = ({ title, text, ...rest }: ReferenceText): ReferenceText => ({ title, text: withoutAddresses(text.slice(0, mostText * 3)).slice(0, mostText), ...rest });

// What follows a name in an address: "solidjs.com", "rust-lang.org".
const nameEndings = /(?:js|lang|css|db|project|docs?)$/;

// What a site goes by, from its address: "solidjs", "solid" and "js" for docs.solidjs.com. It is all over its titles, where it
// says nothing about a page.
export function siteNames(address: string | undefined): ReadonlySet<string> {
  if (!address || !URL.canParse(address)) return new Set();
  const names = new URL(address).hostname.split(".").slice(0, -1).flatMap((label) => {
    const run = label.replaceAll("-", ""), [ending = ""] = nameEndings.exec(run) ?? [];
    return [run, ...label.split("-"), run.slice(0, run.length - ending.length), ending];
  });
  return new Set(names.flatMap((name) => nameWords(name)?.whole ?? []));
}

const leastHalf = 3;

function compoundsOf(words: ReadonlyMap<string, Word>, names: readonly Name[]): Shelf["compounds"] {
  const found = new Map<string, readonly string[]>();
  const isNamed = (word: string) => !!words.get(word)?.named;
  for (const { word } of names)
    for (let at = leastHalf; at <= word.length - leastHalf; at++) {
      const halves = [word.slice(0, at), word.slice(at)];
      if (halves.every(isNamed)) found.set(word, halves);
    }
  return found;
}

// Gives way while it works, as a site can have thousands of pages. Pages that can't be read now are left out.
export async function makeShelf(places: readonly PagePlace[], read: ReadPage, from: Shelf["from"], signal?: AbortSignal): Promise<Shelf> {
  const slices = createSlices();
  const split = createSplitter();
  const words = new Map<string, Word>();
  const spelled = new Map<string, string>();
  const pages: DocsPage[] = [];
  for (const place of places) {
    const text = await read(place).catch(() => null);
    signal?.throwIfAborted();
    if (slices.due()) await slices.rest();
    if (!text) continue;
    for (const [word, entry] of countPage(readable(text), split, spelled)) {
      let known = words.get(word);
      if (!known) words.set(word, (known = { entries: [], titled: 0, named: 0 }));
      known.entries.push(pages.length * perPage + entry);
      if (entry & inTitle) known.titled++;
      if (entry & (inTitle | inHeading)) known.named++;
    }
    pages.push({ ...place, title: text.title, site: siteNames(text.web) });
    if (slices.due()) await slices.rest();
  }
  const names = [...spelled].map(([word, written]) => ({ word, written })).sort((a, b) => compareText(a.word, b.word));
  return { from, pages, words, names, compounds: compoundsOf(words, names) };
}

// The first of `names` that isn't before `word`, found by halves.
function placeOf(names: readonly Name[], word: string): number {
  let from = 0, to = names.length;
  while (from < to) {
    const middle = (from + to) >> 1;
    if (compareText(names[middle].word, word) < 0) from = middle + 1;
    else to = middle;
  }
  return from;
}

// Names in titles and headings that begin like this one, as they are written there; none when there are more than `most`.
export function beginning({ names }: Shelf, start: string, most: number): string[] {
  const from = placeOf(names, start);
  let to = from;
  while (to - from <= most && names[to]?.word.startsWith(start)) to++;
  return to - from > most ? [] : names.slice(from, to).map(({ written }) => written);
}

export interface PageWord { page: DocsPage; times: number; titled: boolean; headed: boolean }

export function* pagesWith({ pages, words }: Shelf, word: string): Generator<PageWord> {
  for (const entry of words.get(word)?.entries ?? [])
    yield { page: pages[Math.floor(entry / perPage)], times: entry & mostTimes, titled: (entry & inTitle) > 0, headed: (entry & inHeading) > 0 };
}

// The words of a title or heading, without what its site goes by. `wholes`: of its names that have several.
export interface Heading { words: readonly string[]; wholes: readonly string[] }
export const headingOf = (text: string, site?: ReadonlySet<string>): Heading => {
  const names = [...text.matchAll(namePattern)].flatMap(([name]) => nameWords(name) ?? []).filter(({ whole }) => !site?.has(whole));
  return { words: [...new Set(names.flatMap(({ parts }) => parts))], wholes: names.flatMap(({ whole, parts }) => (parts.length > 1 ? [whole] : [])) };
};

// A passage with how often it has each word. `path`: the headings it is under and what it defines, the nearest last.
// `inside`: the headings in it. `place`: the same for all pieces of one text.
export interface OpenPassage { passage: Passage; words: ReadonlyMap<string, number>; path: readonly Heading[]; inside: readonly Heading[]; place: string; part: number }

function headingsIn(text: string): string[] {
  let fenced = false;
  return text.split("\n").flatMap((line) => {
    if (/^[ \t]*```/.test(line)) fenced = !fenced;
    return fenced ? [] : /^ {0,3}#{1,6}[ \t]+(.+)$/.exec(line)?.[1] ?? [];
  });
}

// C++ calls these by itself.
const destructor = /^\W*~/;

async function openPassages({ channel, item }: PagePlace, text: ReferenceText): Promise<OpenPassage[]> {
  const slices = createSlices();
  const split = createSplitter();
  const page = readable(text);
  await slices.rest();
  const passages = channel === undefined ? webPassages(page.title, item, page.text) : markdownPassages(page, channel, item);
  const found: OpenPassage[] = [];
  const site = siteNames(text.web), heading = (name: string) => headingOf(name, site);
  for (const passage of passages) {
    if (slices.due()) await slices.rest();
    const { path, part, ...own } = passage;
    if (destructor.test(path.at(-1) ?? "")) continue;
    const words = new Map<string, number>();
    for (const name of split(passage.text)) for (const word of wordsOf(name)) words.set(word, (words.get(word) ?? 0) + 1);
    found.push({ passage: own, words, path: path.map(heading), inside: headingsIn(passage.text).map(heading), place: [item, ...path].join("\n"), part });
  }
  return found;
}

// Pages that stay open: whoever writes about a thing stays with it for a while.
const mostOpen = 60;

export type OpenPage = (page: DocsPage) => Promise<readonly OpenPassage[]>;

export function createOpener(read: ReadPage): OpenPage {
  // The one used last is at the end.
  const opened = new Map<DocsPage, Promise<OpenPassage[]>>();
  return (page) => {
    const known = opened.get(page) ?? read(page).then((text) => (text ? openPassages(page, text) : []));
    opened.delete(page);
    opened.set(page, known);
    // Someone who has it may come online.
    known.catch(() => opened.delete(page));
    if (opened.size > mostOpen) opened.delete(opened.keys().next().value!);
    return known.catch(() => []);
  };
}
