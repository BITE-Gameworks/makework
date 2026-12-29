// Clones a documentation site: looks at the page a link leads to, goes through the pages of the chosen part of its site,
// and packs them into one archive (archive.ts).
import { ShownError } from "../../../../api/client";
import { plural } from "../../../../core/plural";
import { typedAddress } from "../../../../core/searchResults";
import type { ChannelContext } from "../../../types";
import { absolute, unreadable } from "../../../pageCopy";
import { ArchiveWriter, type SitePage } from "./archive";
import { SiteAssets, copyPage, isPlainText, readDocument, replaced } from "./copyPage";
import { crawl, type Crawled, type FetchedPage } from "./crawl";
import { Outline } from "./outline";
import { plain } from "../../../../markdown/plain";
import { linksOf, menuOf, pageTitle, siteTitle, wordsIn } from "./readPage";
import { areaName, inArea, noRobots, pageFile, pageKey, readRobots, readSitemap, sectionOf, siteOf, type Area, type CloneScope, type Robots } from "./scope";

export type WebPages = NonNullable<ChannelContext["webPages"]>;

export const usualPages = 500;
export const mostPages = 2000;
const maxBytes = 100_000_000;
// Pages still need room once the pictures took theirs.
const maxAssetBytes = 85_000_000;
const mostSitemaps = 8;
// A page with less than this may be waiting for its scripts.
const fewWords = 600;

export interface Look {
  page: FetchedPage;
  title: string;
  siteTitle: string;
  // The site's pages only have their text once their scripts ran.
  scripted: boolean;
  robots: Robots;
  sitemap: string[];
  // What can be cloned, with the pages known of so far.
  choices: { scope: CloneScope; name: string; area: Area; known: number }[];
}

// Links in a markdown page, relative ones too.
const markdownLinks = (text: string, url: string) =>
  [...text.matchAll(/(?<!!)\[[^\]\n]*\]\(<?([^)\s>]+)/g)].map((m) => absolute(m[1], url)).filter(Boolean);
const markdownTitle = (page: FetchedPage) =>
  /^---\n(?:.*\n)*?title:\s*["']?(.+?)["']?\s*\n/.exec(page.html)?.[1].slice(0, 200) ??
  (plain(/^#\s+(.+?)\s*#*$/m.exec(page.html)?.[1] ?? "").slice(0, 200) || decodeName(new URL(page.url).pathname.split("/").findLast(Boolean) ?? "") || new URL(page.url).host);

function decodeName(name: string): string {
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

// A markdown page with its pictures as files of the archive, and without the settings some sites keep above the text.
async function withPictures(page: FetchedPage, file: string, assets: SiteAssets): Promise<string> {
  const text = page.html.replaceAll(/\r\n?/g, "\n").replace(/^---\n[\s\S]*?\n---\n+/, "");
  const up = "../".repeat(file.split("/").length - 1);
  // The app shows no pictures inside links, so those (badges, mostly) become plain pictures.
  const shown = text.replaceAll(/\[(!\[[^\]\n]*\]\([^)\n]*\))\]\([^)\n]*\)/g, "$1");
  return replaced(shown, /(!\[[^\]\n]*\]\()<?([^)\s>]+)>?/g, async ([all, start, address]) => {
    const name = await assets.picture(absolute(address, page.url));
    return name ? `${start}${up}${name}` : all;
  });
}

async function sitemapOf(web: WebPages, robots: Robots, page: string): Promise<string[]> {
  const waiting = robots.sitemaps.length ? robots.sitemaps.slice() : [new URL("/sitemap.xml", page).href];
  const found: string[] = [];
  for (let read = 0; waiting.length && read < mostSitemaps; read++) {
    const map = await web.html(waiting.shift()!).then((r) => readSitemap(r.html), () => null);
    if (map?.maps) waiting.push(...map.addresses);
    else if (map) found.push(...map.addresses);
  }
  return found;
}

// Reads the page as sent, and as a browser shows it where that is refused or nearly empty.
async function firstPage(web: WebPages, address: string): Promise<{ page: FetchedPage; scripted: boolean }> {
  let refusal: unknown;
  const sent: FetchedPage | null = await web.html(address).catch((e: unknown) => {
    refusal = e;
    return null;
  });
  if (sent && isPlainText(sent)) return { page: sent, scripted: false };
  const words = sent ? wordsIn(readDocument(sent)) : 0;
  if (sent && words >= fewWords) return { page: sent, scripted: false };
  const shown: FetchedPage | null = await web.html(address, { rendered: true }).catch(() => null);
  if (shown && wordsIn(readDocument(shown)) > words * 1.5 + 100) return { page: shown, scripted: true };
  if (sent) return { page: sent, scripted: false };
  throw unreadable(refusal);
}

export async function lookAt(web: WebPages, typed: string): Promise<Look> {
  const address = typedAddress(typed);
  if (!address) throw new ShownError("That isn't a web address.");
  const { page, scripted } = await firstPage(web, address);
  const plain = isPlainText(page);
  const doc = plain ? null : readDocument(page);
  const links = doc ? linksOf(doc, page.url) : markdownLinks(page.html, page.url);
  const robots = await web.html(new URL("/robots.txt", page.url).href).then((r) => (/^\s*</.test(r.html) ? noRobots : readRobots(r.html)), () => noRobots);
  const sitemap = await sitemapOf(web, robots, page.url);
  const known = (area: Area) => new Set([page.url, ...links, ...sitemap].filter((a) => inArea(area, a)).map(pageKey)).size;
  const section = sectionOf(page.url, links);
  const site = siteOf(page.url);
  const choices: Look["choices"] = [{ scope: "page", name: "This page", area: section, known: 1 }];
  if (section.prefix) choices.push({ scope: "section", name: areaName(section), area: section, known: known(section) });
  choices.push({ scope: "site", name: areaName(site), area: site, known: known(site) });
  const title = doc ? pageTitle(doc) : markdownTitle(page);
  return { page, title: title || section.host, siteTitle: (doc && siteTitle(doc)) || section.host, scripted, robots, sitemap, choices };
}

export interface CloneOptions {
  scope: CloneScope;
  limit?: number;
  signal?: AbortSignal;
  onProgress?(taken: number, known: number): void;
}

export interface ClonedSite {
  archive: Blob;
  title: string;
  url: string;
  scope: CloneScope;
  pages: number;
  // What was left out, for people; "" when nothing was.
  note: string;
}

export async function cloneSite(web: WebPages, look: Look, options: CloneOptions): Promise<ClonedSite> {
  const choice = look.choices.find((c) => c.scope === options.scope) ?? look.choices.at(-1)!;
  const { area } = choice;
  const { signal } = options;
  const archive = new ArchiveWriter();
  const assets = new SiteAssets(web, archive, maxAssetBytes, signal);
  const outline = new Outline();
  const pages = new Map<string, SitePage>();
  const files = new Set<string>();
  const start = pageKey(look.page.url) ?? look.page.url;

  const fileFor = (key: string) => {
    const wanted = pageFile(key);
    let file = wanted;
    for (let n = 2; files.has(file.toLowerCase()); n++) file = `${wanted}-${n}`;
    files.add(file.toLowerCase());
    return file;
  };
  const take = async (page: FetchedPage, key: string): Promise<string[]> => {
    const file = fileFor(key);
    const entry: SitePage = { title: "", parent: null, key, url: page.url, file };
    if (isPlainText(page)) {
      archive.add(`${file}.md`, await withPictures(page, file, assets));
      pages.set(key, { ...entry, title: markdownTitle(page) });
      return markdownLinks(page.html, page.url);
    }
    const doc = readDocument(page);
    const links = linksOf(doc, page.url);
    const title = pageTitle(doc) || key;
    if (options.scope !== "page") {
      const menu = menuOf(doc, page.url, area);
      // The page the link led to comes first where its menu doesn't name it.
      if (key === start && !menu.some((line) => line.key === key)) outline.addMenu([{ key, title, parent: null }]);
      outline.addMenu(menu);
    }
    pages.set(key, { ...entry, title, ...await copyPage(page, doc, file, assets, archive) });
    return links;
  };

  const crawled = await crawl({
    start: look.page, area, alone: options.scope === "page", limit: Math.min(options.limit ?? usualPages, mostPages),
    fetch: (address) => web.html(address, look.scripted ? { rendered: true } : undefined),
    take, more: async () => look.sitemap, allows: look.robots.allows, delayMs: look.robots.delayMs, atOnce: look.scripted ? 1 : undefined,
    full: () => archive.size > maxBytes, signal, onProgress: options.onProgress,
  });
  const rows = outline.rows([...pages].map(([key, page]) => ({ key, title: page.title })), start);
  const title = (options.scope === "page" ? look.title : look.siteTitle).slice(0, 200);
  const blob = archive.finish({
    url: look.page.url, title, scope: choice.scope, made: new Date().toISOString(), moved: Object.fromEntries(crawled.moved),
    pages: rows.map((row) => ({ ...(row.key !== null && pages.get(row.key)), title: row.title, parent: row.parent })),
  });
  return { archive: blob, title, url: look.page.url, scope: choice.scope, pages: pages.size, note: leftOut(crawled, assets.missing) };
}

function leftOut(crawled: Crawled, missing: number): string {
  return [
    crawled.left && `${plural(crawled.left, "more page")} ${crawled.left === 1 ? "was" : "were"} left out, since the clone reached its limit.`,
    crawled.failed && `${plural(crawled.failed, "page")} couldn't be read.`,
    crawled.refused && `The site asks programs not to read ${plural(crawled.refused, "page")}.`,
    missing && `${missing} of its pictures, fonts and styles couldn't be kept.`,
  ].filter(Boolean).join(" ");
}
