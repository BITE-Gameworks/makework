// What a page of a site says: its title, its links, its menu and the part of it that is the text.
import { absolute, squash } from "../../../pageCopy";
import type { MenuLine } from "./outline";
import { inArea, pageKey, type Area } from "./scope";

// The mark many sites put behind a heading for a link to it.
const headingMark = /[¶#§🔗\u200b\ufeff]+$/u;
export const cleanTitle = (text: string) => squash(squash(text).replace(headingMark, "")).slice(0, 200);

const titleBreaks = [" | ", " — ", " – ", " · ", " :: ", " - "];

// A page title in two: the page's own part, and the site's after the last break.
function titleParts(title: string): [string, string] {
  for (const at of titleBreaks) {
    const i = title.lastIndexOf(at);
    if (i > 0) return [title.slice(0, i), title.slice(i + at.length)];
  }
  return [title, ""];
}

const textRoots = [
  "main article", "[role='main'] article", ".theme-doc-markdown", ".md-content article", ".markdown-body", "article[role='main']", "main .content",
  "[role='main']", "main", "article", "#content", ".document .body", ".content", "#main",
];

// The element holding the page's text, without the site's menus around it.
export function textRootOf(doc: Document): Element {
  for (const selector of textRoots) {
    const found = [...doc.querySelectorAll(selector)].sort((a, b) => (b.textContent?.length ?? 0) - (a.textContent?.length ?? 0))[0];
    if (found && squash(found.textContent ?? "").length > 40) return found;
  }
  return doc.body;
}

export function pageTitle(doc: Document): string {
  const heading = textRootOf(doc).querySelector("h1") ?? doc.querySelector("h1");
  return cleanTitle(heading?.textContent ?? "") || cleanTitle(titleParts(squash(doc.title))[0]);
}

export function siteTitle(doc: Document): string {
  const named = doc.querySelector("meta[property='og:site_name']")?.getAttribute("content");
  return cleanTitle(named || titleParts(squash(doc.title))[1] || doc.title);
}

// The page's own words, without scripts: how much there is to read.
export function wordsIn(doc: Document): number {
  const body = doc.body.cloneNode(true) as Element;
  for (const element of body.querySelectorAll("script, style, noscript, template")) element.remove();
  return squash(body.textContent ?? "").length;
}

export function linksOf(doc: Document, url: string): string[] {
  const links = new Set<string>();
  for (const a of doc.querySelectorAll("a[href]")) {
    const address = absolute(a.getAttribute("href")!, url);
    if (address && !address.startsWith("data:")) links.add(address);
  }
  return [...links];
}

const menus = "nav, aside, [role='navigation'], .sidebar, #sidebar, .toctree-wrapper, .toc, [class*='sidebar' i], [class*='menu' i], [class*='toc' i]";
const leastLinks = 3;

// Some menus have a line's name twice, once for its button.
const once = (text: string) => /^(.+) \1$/.exec(text)?.[1] ?? text;

const ownLink = (item: Element) => [...item.querySelectorAll("a[href]")].find((a) => a.closest("li") === item);

// A list item's own words, without those of the list inside it.
function labelOf(item: Element): string {
  const copy = item.cloneNode(true) as Element;
  for (const list of copy.querySelectorAll("ul, ol, svg")) list.remove();
  const text = once(cleanTitle(copy.textContent ?? ""));
  return text.length <= 80 ? text : "";
}

// The page's menu of the site: the element with the most links to different pages of it, as lines under each other the way
// its lists are nested. Empty when the page has none.
export function menuOf(doc: Document, url: string, area: Area): MenuLine[] {
  const keyOf = (a: Element) => {
    const address = absolute(a.getAttribute("href") ?? "", url);
    return address && inArea(area, address) ? pageKey(address) : null;
  };
  const counted = [...doc.querySelectorAll(menus)]
    .map((menu) => ({ menu, count: new Set([...menu.querySelectorAll("a[href]")].map(keyOf).filter(Boolean)).size }));
  const most = Math.max(leastLinks, ...counted.map((c) => c.count));
  // Of those around the same links, the inner one: it comes later in the page.
  const best = counted.findLast((c) => c.count === most)?.menu;
  if (!best) return [];

  const lines: MenuLine[] = [];
  const lineOf = new Map<Element, number>();
  // The line of the closest list item above, made as a label when it has no link of its own.
  const above = (element: Element): number | null => {
    const item = element.parentElement?.closest("li");
    if (!item || !best.contains(item)) return null;
    const known = lineOf.get(item);
    if (known !== undefined) return known;
    const parent = above(item);
    const title = ownLink(item) ? "" : labelOf(item);
    if (!title) return parent;
    lineOf.set(item, lines.push({ key: null, title, parent }) - 1);
    return lines.length - 1;
  };
  for (const a of best.querySelectorAll("a[href]")) {
    const key = keyOf(a);
    const title = once(cleanTitle(a.textContent ?? "")) || cleanTitle(a.getAttribute("title") ?? a.getAttribute("aria-label") ?? "");
    if (key === null || !title) continue;
    const item = a.closest("li");
    const inside = item && best.contains(item) ? item : null;
    const parent = above(inside ?? a);
    const line = lines.push({ key, title, parent }) - 1;
    if (inside && !lineOf.has(inside)) lineOf.set(inside, line);
  }
  // A link to a part of a page comes after the page's own, and is not a line.
  const first = new Map<string, number>();
  const at: number[] = [];
  const kept: MenuLine[] = [];
  lines.forEach((line, i) => {
    const seen = line.key === null ? undefined : first.get(line.key);
    if (seen !== undefined) return void (at[i] = seen);
    at[i] = kept.push({ ...line, parent: line.parent === null ? null : at[line.parent] }) - 1;
    if (line.key !== null) first.set(line.key, at[i]);
  });
  return kept;
}
