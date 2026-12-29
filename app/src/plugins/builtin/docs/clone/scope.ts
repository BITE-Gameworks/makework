// Which web pages belong to a cloned site: how their addresses are told apart, what the chosen part of the site is, and
// what the site itself asks of programs that read it (robots.txt, sitemap.xml).
import { safeName } from "../../../../core/fileNames";
import { trimEnd } from "../../../../core/text";

export type CloneScope = "page" | "section" | "site";
export const isCloneScope = (value: unknown): value is CloneScope => value === "page" || value === "section" || value === "site";

// The part of a site to clone: a host and the path its pages start with ("" is all of it).
export interface Area { host: string; prefix: string }

const parsed = (address: string): URL | null => {
  try {
    const url = new URL(address);
    return url.protocol === "http:" || url.protocol === "https:" ? url : null;
  } catch {
    return null;
  }
};

const hostOf = (url: URL) => url.host.toLowerCase().replace(/^www\./, "");
const indexPage = /\/(index|default)\.(html?|php|aspx?)$/i;
// Pages made by a program, told apart by what follows the ?.
const madePage = /\.(php|aspx?|jsp|cgi|pl)$/i;
const notPages = /\.(png|jpe?g|gif|webp|avif|svg|ico|bmp|pdf|epub|zip|tar|t?gz|bz2|xz|7z|rar|exe|msi|dmg|deb|rpm|appimage|whl|jar|css|m?js|map|json|xml|ya?ml|toml|csv|rss|atom|woff2?|ttf|otf|eot|mp[34]|webm|og[gv]|wav|mov|wasm|iso|bin|ipynb)$/i;

// One name for every way a page is linked to: without its #part, its index file and the slash at its end. Null for
// addresses that aren't web pages.
export function pageKey(address: string): string | null {
  const url = parsed(address);
  if (!url || notPages.test(url.pathname)) return null;
  const path = trimEnd(url.pathname.replace(indexPage, "/").replaceAll(/\/{2,}/g, "/"), "/");
  return `${hostOf(url)}${path}${madePage.test(path) ? url.search : ""}`;
}

export const partOf = (address: string): string => parsed(address)?.hash ?? "";

// The file a page has in the clone, readable when the archive is unpacked: "pages/learn/state".
export function pageFile(key: string): string {
  const parts = key.split("/").slice(1).map((part) => {
    let name = part;
    try { name = decodeURIComponent(part); } catch { /* kept as it is written */ }
    return safeName(name.replace(/\.(x?html?|md|markdown)$/i, ""));
  });
  return ["pages", ...(parts.length ? parts : ["index"])].join("/");
}

const folderOf = (path: string) => path.slice(0, path.lastIndexOf("/"));

// The section a page belongs to: everything below its address when it links to pages there, else its folder.
export function sectionOf(address: string, links: readonly string[]): Area {
  const url = parsed(address)!;
  const host = hostOf(url);
  const path = url.pathname;
  if (path.endsWith("/") || indexPage.test(path)) return { host, prefix: folderOf(path) };
  const below = `${host}${path}/`;
  if (links.some((link) => pageKey(link)?.startsWith(below))) return { host, prefix: path };
  return { host, prefix: folderOf(path) };
}

export const siteOf = (address: string): Area => ({ host: hostOf(parsed(address)!), prefix: "" });

export function inArea(area: Area, address: string): boolean {
  const key = pageKey(address);
  if (key === null) return false;
  const start = `${area.host}${area.prefix}`;
  return key === start || key.startsWith(`${start}/`);
}

export const areaName = (area: Area) => `${area.host}${area.prefix}`;

// ---- robots.txt

export interface Robots { allows(address: string): boolean; delayMs: number; sitemaps: string[] }

export const noRobots: Robots = { allows: () => true, delayMs: 0, sitemaps: [] };
const robotName = "makeworkbot";
const maxDelayMs = 10_000;

function rulePattern(path: string): RegExp {
  const end = path.endsWith("$");
  const text = (end ? path.slice(0, -1) : path).split(/\*+/).map((part) => part.replace(/[.+?^${}()|[\]\\]/g, String.raw`\$&`)).join(".*?");
  return new RegExp(`^${text}${end ? "$" : ""}`);
}

// The group that names this app, else the one for everyone. The longest rule that fits a path decides, and allowing wins.
export function readRobots(text: string): Robots {
  const groups: { names: string[]; rules: { allow: boolean; length: number; fits: RegExp }[]; delay: number }[] = [];
  const sitemaps: string[] = [];
  let naming = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.split("#")[0];
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    const field = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (field === "sitemap") sitemaps.push(value);
    else if (field === "user-agent") {
      if (!naming) groups.push({ names: [], rules: [], delay: 0 });
      groups.at(-1)!.names.push(value.toLowerCase());
      naming = true;
    } else {
      naming = false;
      const group = groups.at(-1);
      if (!group) continue;
      if ((field === "allow" || field === "disallow") && value) group.rules.push({ allow: field === "allow", length: value.length, fits: rulePattern(value) });
      if (field === "crawl-delay") group.delay = Number(value) || 0;
    }
  }
  const own = groups.filter((g) => g.names.includes(robotName));
  const mine = own.length ? own : groups.filter((g) => g.names.includes("*"));
  const rules = mine.flatMap((g) => g.rules).sort((a, b) => b.length - a.length || Number(b.allow) - Number(a.allow));
  return {
    sitemaps,
    delayMs: Math.min(maxDelayMs, Math.max(0, ...mine.map((g) => g.delay * 1000))),
    allows(address) {
      const url = parsed(address);
      if (!url) return false;
      const path = url.pathname + url.search;
      return rules.find((rule) => rule.fits.test(path))?.allow ?? true;
    },
  };
}

// ---- sitemap.xml

// The addresses a sitemap lists; `maps` when it is a list of other sitemaps.
export function readSitemap(xml: string): { maps: boolean; addresses: string[] } {
  const addresses = [...xml.matchAll(/<loc>([^<]*)<\/loc>/gi)].map((m) => m[1].trim().replaceAll("&amp;", "&")).filter((a) => parsed(a) !== null);
  return { maps: /<sitemapindex[\s>]/i.test(xml), addresses };
}
