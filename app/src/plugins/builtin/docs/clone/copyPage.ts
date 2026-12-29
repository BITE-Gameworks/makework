// One page of a site for the archive: its HTML without scripts, the stylesheets it goes by, and its text as markdown.
// Pictures, fonts and stylesheets are fetched once for the whole site.
import { extensionOfMime } from "../../../../core/fileNames";
import type { ChannelContext } from "../../../types";
import { absolute, parsePage, sanitizePage } from "../../../pageCopy";
import type { ArchiveWriter, PageStyle, SitePage } from "./archive";
import type { FetchedPage } from "./crawl";
import { textRootOf } from "./readPage";
import { toMarkdown } from "./toMarkdown";

type WebPages = NonNullable<ChannelContext["webPages"]>;

const maxPicture = 4_000_000;
const maxSheet = 1_500_000;
const mostSheets = 40;
const mostFonts = 60;
const importDepth = 3;
const atOnce = 6;

const cssUrl = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]*))\s*\)/gi;
const cssImport = /@import\s+(?:url\(\s*)?["']?([^"')\s;]+)["']?\s*\)?\s*([^;]*);/gi;
const fontFace = /@font-face\s*{[^}]*}/gi;
const fontKinds = [/\.woff2(\?|#|$)|format\(["']?woff2/i, /\.woff(\?|#|$)|format\(["']?woff["')]/i, /\.[ot]tf(\?|#|$)|format\(["']?(truetype|opentype)/i];

// Whether a face has the Latin letters: sites split fonts by alphabet, and the others fall back to the system's.
const hasLatin = (face: string) => {
  const range = /unicode-range\s*:([^;}]+)/i.exec(face)?.[1];
  return !range || [...range.matchAll(/U\+([\da-f?]+)/gi)].some((m) => parseInt(m[1].replaceAll("?", "0"), 16) < 0x80);
};

const inMedia = (css: string, media: string) => (media && media !== "all" ? `@media ${media} {\n${css}\n}` : css);

export async function replaced(text: string, pattern: RegExp, by: (match: RegExpMatchArray) => Promise<string>): Promise<string> {
  const matches = [...text.matchAll(pattern)];
  const made = await Promise.all(matches.map(by));
  let out = "";
  let last = 0;
  matches.forEach((match, i) => {
    out += text.slice(last, match.index) + made[i];
    last = match.index! + match[0].length;
  });
  return out + text.slice(last);
}

// The pictures, fonts and stylesheets of a site, each kept once under a name of its own. What can't be fetched, or no
// longer fits, is left out.
export class SiteAssets {
  private readonly kept = new Map<string, Promise<string>>();
  private readonly waiting: (() => void)[] = [];
  private running = 0;
  private made = 0;
  private fonts = 0;
  missing = 0;

  constructor(private readonly web: WebPages, private readonly archive: ArchiveWriter, private readonly maxBytes: number, private readonly signal?: AbortSignal) {}

  private once(id: string, make: () => Promise<string>): Promise<string> {
    let kept = this.kept.get(id);
    if (!kept) this.kept.set(id, kept = make().catch(() => {
      this.missing++;
      return "";
    }));
    return kept;
  }

  // Around each fetch only: a stylesheet waits for its own pictures, which need a place in the line too.
  private async fetched<T>(work: () => Promise<T>): Promise<T> {
    if (this.running >= atOnce) await new Promise<void>((resolve) => this.waiting.push(resolve));
    this.running++;
    try {
      this.signal?.throwIfAborted();
      return await work();
    } finally {
      this.running--;
      this.waiting.shift()?.();
    }
  }

  private async store(blob: Blob, letter: string, ending: string, most: number): Promise<string> {
    if (blob.size > most || this.archive.size + blob.size > this.maxBytes) throw new Error("No room for it.");
    const name = `assets/${letter}${++this.made}${ending}`;
    this.archive.add(name, new Uint8Array(await blob.arrayBuffer()), ending !== ".svg" && ending !== ".css");
    return name;
  }

  picture(address: string): Promise<string> {
    if (!/^https?:/i.test(address)) return Promise.resolve("");
    return this.once(address.split("#")[0], async () => {
      const blob = await this.fetched(() => this.web.image(address));
      return this.store(blob, "p", extensionOfMime(blob.type), maxPicture);
    });
  }

  private font(address: string): Promise<string> {
    if (!/^https?:/i.test(address) || !this.web.font) return Promise.resolve("");
    return this.once(address.split("#")[0], async () => {
      if (++this.fonts > mostFonts) return "";
      return this.store(await this.fetched(() => this.web.font!(address)), "f", ".font", maxPicture);
    });
  }

  sheet(address: string): Promise<string> {
    return this.once(`sheet ${address}`, async () => {
      const { html, url } = await this.fetched(() => this.web.html(address));
      return this.storeSheet(await this.css(html, url, importDepth));
    });
  }

  // A stylesheet written into the page; pages of a site often share it.
  written(css: string, url: string): Promise<string> {
    return css.trim() ? this.once(`css ${css}`, async () => this.storeSheet(await this.css(css, url, importDepth))) : Promise.resolve("");
  }

  private storeSheet = (css: string) => this.store(new Blob([css]), "s", ".css", maxSheet);

  // Its imports written in, and its pictures and fonts as names beside it in the archive.
  private async css(css: string, url: string, depth: number): Promise<string> {
    const whole = await replaced(css.replaceAll(/\/\*[\s\S]*?\*\//g, ""), cssImport, async ([, href, media]) => {
      const address = absolute(href, url);
      if (!depth || !address) return "";
      const other = await this.fetched(() => this.web.html(address)).catch(() => null);
      return other ? inMedia(await this.css(other.html, other.url, depth - 1), media.trim()) : "";
    });
    const beside = (name: string) => (name ? `url("${name.slice("assets/".length)}")` : "none");
    const faces = await replaced(whole, fontFace, async ([face]) => {
      const sources = [...face.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)(?:\s*format\([^)]*\))?/gi)];
      if (sources.some((s) => s[1].startsWith("data:") || isBeside(s[1]))) return face;
      const best = fontKinds.map((kind) => sources.find((s) => kind.test(s[0]))).find(Boolean);
      if (!best || !hasLatin(face)) return "";
      const name = await this.font(absolute(best[1], url));
      return name ? `${face.replaceAll(/src\s*:[^;}]*(;|(?=}))/gi, "").replace(/;?\s*}$/, "")};src:${beside(name)}}` : "";
    });
    return replaced(faces, cssUrl, async ([all, a, b, c]) => {
      const href = a ?? b ?? c ?? "";
      if (/^data:/i.test(href) || isBeside(href)) return all;
      return beside(await this.picture(absolute(href, url)));
    });
  }
}

// Named already, by an import within.
const isBeside = (href: string) => /^[pf]\d+\.\w+$/.test(href);

const markdownPage = /\.(md|markdown|txt|rst)$/i;

// Plain text or markdown, which has no looks to keep.
export const isPlainText = (page: FetchedPage) =>
  /^text\/(plain|markdown|x-markdown)/i.test(page.type ?? "") || (markdownPage.test(new URL(page.url).pathname) && !/^\s*<(!doctype|html)/i.test(page.html));

const attributesOf = (element: Element) => Object.fromEntries([...element.attributes]
  .filter((a) => /^(class|id|lang|dir|data-[\w-]+)$/i.test(a.name) && a.value.length < 1000).map((a) => [a.name.toLowerCase(), a.value]));

// Writes the page into the archive under `file`, and gives how it is to be shown.
export async function copyPage(page: FetchedPage, doc: Document, file: string, assets: SiteAssets, archive: ArchiveWriter):
Promise<Pick<SitePage, "html" | "styles" | "htmlAttributes" | "bodyAttributes">> {
  const up = "../".repeat(file.split("/").length - 1);
  const images = [...doc.querySelectorAll("img")];
  const addressOf = (img: Element) =>
    absolute(img.getAttribute("src") || img.getAttribute("data-src") || (img.getAttribute("srcset") ?? "").trim().split(/\s+/)[0] || "", page.url);
  const names = new Map<string, string>();
  await Promise.all([...new Set(images.map(addressOf))].map(async (address) => names.set(address, await assets.picture(address))));
  archive.add(`${file}.md`, toMarkdown(textRootOf(doc), { url: page.url, picture: (address) => (names.get(address) ? up + names.get(address) : "") }));

  const sheets = [...doc.querySelectorAll("style, link[rel~='stylesheet']")].filter((node) =>
    !node.hasAttribute("disabled") && !/\balternate\b/i.test(node.getAttribute("rel") ?? "")).slice(0, mostSheets);
  const styles = (await Promise.all(sheets.map(async (node): Promise<PageStyle> => {
    const media = node.getAttribute("media")?.trim() ?? "";
    const href = absolute(node.getAttribute("href") ?? "", page.url);
    const name = node.tagName === "STYLE" ? await assets.written(node.textContent ?? "", page.url) : href ? await assets.sheet(href) : "";
    return { file: name, ...(media && media !== "all" && !/[{}<;]/.test(media) && { media }) };
  }))).filter((style) => style.file && style.media !== "print");

  for (const node of doc.querySelectorAll("style, picture source")) node.remove();
  for (const a of doc.querySelectorAll("a[href]")) a.setAttribute("href", absolute(a.getAttribute("href")!, page.url));
  for (const element of doc.querySelectorAll("iframe[src], video")) {
    const address = absolute(element.getAttribute("src") ?? element.querySelector("source")?.getAttribute("src") ?? "", page.url);
    if (!address || address.startsWith("data:")) continue;
    const link = doc.createElement("a");
    link.href = address;
    link.textContent = element.getAttribute("title") || `Open from ${new URL(address).host}`;
    element.replaceWith(link);
  }
  for (const img of images) {
    const address = addressOf(img);
    for (const name of ["src", "srcset", "sizes", "loading", "data-src", "data-srcset"]) img.removeAttribute(name);
    // What follows the # chooses between pictures for light and dark pages in some themes' styles.
    if (names.get(address)) img.setAttribute("data-mw-src", names.get(address)! + (/#[\w-]+$/.exec(address)?.[0] ?? ""));
    else if (address.startsWith("data:")) img.setAttribute("src", address);
  }
  archive.add(`${file}.html`, sanitizePage(doc.body.innerHTML));
  return { html: true, styles, htmlAttributes: attributesOf(doc.documentElement), bodyAttributes: attributesOf(doc.body) };
}

export const readDocument = (page: FetchedPage) => parsePage(page.html, page.url);
