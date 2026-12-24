// Reading a linked page in this window: its preview (title, description, picture, icon, some text), its readable
// article (Mozilla's Readability), and a saved copy kept as the channel's content: the article when the page is one,
// else the page as it looked (its HTML without scripts, its styles copied in). Pictures are kept with either. Pages
// come from the desktop app (ChannelContext.webPages); their HTML is other people's and is always sanitized.
import { Readability, isProbablyReaderable } from "@mozilla/readability";
import DOMPurify from "dompurify";
import { ShownError } from "../../../api/client";
import { hostName } from "../../../core/text";
import type { ChannelContext } from "../../types";
import type { Preview } from "./data";

type WebPages = NonNullable<ChannelContext["webPages"]>;

const maxExcerpt = 2000;
const maxSavedPictures = 40;
const maxIconBytes = 200_000;
const maxPreviewBytes = 4_000_000;
const maxPagePictures = 60;
const maxSheets = 20;
const maxCss = 2_000_000;

function parse(html: string, url: string): Document {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const base = doc.createElement("base");
  base.href = url;
  doc.head.prepend(base);
  return doc;
}

const meta = (doc: Document, ...names: string[]) => {
  for (const name of names) {
    const value = doc.querySelector(`meta[property="${name}"], meta[name="${name}"]`)?.getAttribute("content")?.trim();
    if (value) return value;
  }
  return "";
};

const absolute = (href: string, base: string) => {
  try {
    const url = new URL(href, base);
    if (url.protocol === "data:") return href.startsWith("data:image/") ? href : "";
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : "";
  } catch {
    return "";
  }
};

const squash = (text: string) => text.replace(/\s+/g, " ").trim();

function article(doc: Document) {
  try {
    return new Readability(doc.cloneNode(true) as Document, { charThreshold: 200 }).parse();
  } catch {
    return null;
  }
}

// What a page says about itself, with the addresses of its picture and icon still on the web.
export function pageInfo(html: string, url: string): { title: string; description: string; excerpt: string; site: string; image: string; icon: string } {
  const doc = parse(html, url);
  const read = article(doc);
  const iconHref = [...doc.querySelectorAll<HTMLLinkElement>("link[rel~='icon'], link[rel='apple-touch-icon']")]
    .map((l) => l.getAttribute("href") ?? "").find(Boolean) ?? "/favicon.ico";
  return {
    title: squash(meta(doc, "og:title", "twitter:title") || doc.title || read?.title || ""),
    description: squash(meta(doc, "og:description", "twitter:description", "description") || read?.excerpt || ""),
    excerpt: squash(read?.textContent ?? doc.body?.textContent ?? "").slice(0, maxExcerpt),
    site: squash(meta(doc, "og:site_name")) || hostName(url),
    image: absolute(meta(doc, "og:image", "og:image:url", "twitter:image", "twitter:image:src"), url),
    icon: absolute(iconHref, url),
  };
}

function fromDataUrl(url: string): Blob {
  const [head, data = ""] = url.split(",", 2);
  const type = head.slice(5).split(";")[0];
  if (!/;base64$/i.test(head)) return new Blob([decodeURIComponent(data)], { type });
  const binary = atob(data);
  return new Blob([Uint8Array.from(binary, (c) => c.charCodeAt(0))], { type });
}

// Pictures inside a page (data: urls, as in single-file saves) need no desktop app; others are fetched by it.
async function storeImage(web: WebPages | undefined, store: ChannelContext["files"], url: string, name: string, maxBytes: number): Promise<string> {
  if (!url || !store) return "";
  const inline = url.startsWith("data:image/");
  if (!inline && !web) return "";
  try {
    const blob = inline ? fromDataUrl(url) : await web!.image(url);
    if (blob.size > maxBytes) return "";
    return (await store.store(new File([blob], name, { type: blob.type }))).url;
  } catch {
    return "";
  }
}

// Reads a link's page and keeps its picture and icon in the channel's content. Null when the page can't be read.
export async function previewPage(ctx: Pick<ChannelContext, "webPages" | "files">, url: string): Promise<Preview | null> {
  if (!ctx.webPages) return null;
  let page;
  try {
    page = await ctx.webPages.html(url);
  } catch {
    return null;
  }
  return previewOf(ctx, page);
}

// The preview of a page already read, its picture and icon kept in the channel's content.
export async function previewOf(ctx: Pick<ChannelContext, "webPages" | "files">, page: { url: string; html: string }): Promise<Preview> {
  const web = ctx.webPages;
  const info = pageInfo(page.html, page.url);
  const [image, icon] = await Promise.all([
    storeImage(web, ctx.files, info.image, "preview", maxPreviewBytes),
    storeImage(web, ctx.files, info.icon, "icon", maxIconBytes),
  ]);
  return { ...info, image, icon };
}

const sanitize = (html: string) => DOMPurify.sanitize(html, {
  FORBID_TAGS: ["style", "form", "input", "button", "textarea", "select", "iframe", "object", "embed", "video", "audio", "source"],
  FORBID_ATTR: ["style", "class", "id"],
});

export interface ReadablePage {
  title: string; byline: string; site: string; url: string; html: string;
  // "page": a copy of a whole page, shown in a sandboxed frame (pageFrame), with the classes its html and body had.
  kind?: "article" | "page";
  htmlClass?: string;
  bodyClass?: string;
}

// Why a page couldn't be read, said for people: sites that refuse apps keep refusing.
function unreadable(e: unknown): ShownError {
  const message = e instanceof Error ? e.message : String(e);
  if (/answered (401|403|429|451|503)/.test(message)) return new ShownError("This site doesn't let apps read its pages.");
  return new ShownError(`The page couldn't be read: ${message}`);
}

// A page's article, sanitized, with its pictures still on the web.
export async function readPage(web: WebPages, url: string): Promise<ReadablePage | null> {
  const page = await web.html(url, { rendered: true }).catch((e: unknown) => {
    throw unreadable(e);
  });
  return articleOf(page);
}

// Null when the page isn't an article (an app, a map, a video): Firefox's test for showing its reader view.
export function articleOf(page: { url: string; html: string }): ReadablePage | null {
  const doc = parse(page.html, page.url);
  if (!isProbablyReaderable(doc)) return null;
  const read = article(doc);
  if (!read?.content) return null;
  const content = parse(`<article>${read.content}</article>`, page.url);
  for (const img of content.querySelectorAll("img")) {
    const src = absolute(img.getAttribute("src") ?? img.getAttribute("data-src") ?? "", page.url);
    img.removeAttribute("srcset");
    if (src) img.setAttribute("src", src);
    else img.remove();
  }
  for (const a of content.querySelectorAll("a[href]")) a.setAttribute("href", absolute(a.getAttribute("href")!, page.url));
  return {
    title: read.title || doc.title, byline: read.byline ?? "", site: read.siteName ?? hostName(page.url), url: page.url,
    html: sanitize(content.querySelector("article")!.innerHTML),
  };
}

// Keeps a page in the channel's content, readable when the link is gone or can't be reached: its article when it has
// one, else the page as it looked. The copy's content url.
export async function savePage(ctx: Pick<ChannelContext, "webPages" | "files">, url: string): Promise<string> {
  if (!ctx.webPages) throw new ShownError("Saving pages needs the desktop app.");
  const page = await ctx.webPages.html(url, { rendered: true }).catch((e: unknown) => {
    throw unreadable(e);
  });
  return saveCopy(ctx, page);
}

// A page already read, kept as its article or else as it looked.
export function saveCopy(ctx: Pick<ChannelContext, "webPages" | "files">, page: { url: string; html: string }): Promise<string> {
  const read = articleOf(page);
  return read ? saveArticle(ctx, read) : savePageCopy(ctx, page);
}

// What a page copy may hold: no scripts, frames, plugins or forms that go anywhere, and its own looks kept (classes,
// ids and inline styles, which articles drop).
const sanitizePage = (html: string) => DOMPurify.sanitize(html, {
  ADD_TAGS: ["style"],
  FORBID_TAGS: ["script", "noscript", "iframe", "frame", "object", "embed", "base", "meta", "link", "video", "audio", "source", "portal"],
  FORCE_BODY: true,
});

// Stylesheets may only point at data: urls; anything else would be fetched from the web when the copy is shown.
const offline = (css: string) => css.replace(/@import[^;]*;/gi, "").replace(/url\(\s*(['"]?)(?!data:)[^)'"]*\1\s*\)/gi, "none");

// DOMPurify drops a whole stylesheet with anything like a tag in it: a picture written into it ("<svg ...>"), a comment.
// CSS reads the escape as the same character, except in a condition (width<600px), where a space does.
export const withoutTags = (css: string) => css
  .replace(/@(media|container)[^{;]*/gi, (rule) => rule.replace(/<(?=[\w/!])/g, "< "))
  .replace(/<(?=[\w/!])/g, "\\3c ");

async function savePageCopy(ctx: Pick<ChannelContext, "webPages" | "files">, page: { url: string; html: string }): Promise<string> {
  const web = ctx.webPages;
  const files = ctx.files;
  if (!files) throw new ShownError("Pages can't be saved here.");
  const doc = parse(page.html, page.url);
  const title = squash(doc.title) || hostName(page.url);
  const sheets: string[] = [];
  let cssSize = 0;
  for (const node of doc.querySelectorAll("style, link[rel~='stylesheet']")) {
    let css = node.textContent ?? "";
    if (node.tagName === "LINK") {
      const href = absolute(node.getAttribute("href") ?? "", page.url);
      css = web && sheets.length < maxSheets && href ? await web.html(href).then((r) => r.html, () => "") : "";
    }
    if (cssSize + css.length > maxCss) continue;
    cssSize += css.length;
    sheets.push(withoutTags(offline(css)));
  }
  for (const element of doc.querySelectorAll<HTMLElement>("[style]")) element.setAttribute("style", offline(element.getAttribute("style")!));
  for (const a of doc.querySelectorAll("a[href]")) a.setAttribute("href", absolute(a.getAttribute("href")!, page.url));
  for (const source of doc.querySelectorAll("picture source")) source.remove();
  const images = [...doc.querySelectorAll("img")];
  await Promise.all(images.map(async (img, i) => {
    const candidate = img.getAttribute("src") || img.getAttribute("data-src") || (img.getAttribute("srcset") ?? "").trim().split(/\s+/)[0] || "";
    const src = absolute(candidate, page.url);
    const stored = i < maxPagePictures && src ? await storeImage(web, files, src, `picture-${i}`, maxPreviewBytes) : "";
    img.removeAttribute("src");
    img.removeAttribute("srcset");
    img.removeAttribute("loading");
    if (stored) img.setAttribute("data-mw-src", stored);
  }));
  const body = sanitizePage(doc.body.innerHTML);
  const header = doc.createElement("header");
  const info = { kind: "page", title, byline: "", site: hostName(page.url), url: page.url,
    htmlClass: doc.documentElement.className, bodyClass: doc.body.className };
  for (const [key, value] of Object.entries(info)) header.dataset[key] = value;
  const styles = sheets.map((css) => `<style>${css}</style>`).join("");
  const copy = `<!DOCTYPE html><meta charset="utf-8"><title>${escape(title)}</title>${header.outerHTML}<div data-mw-page>${styles}${body}</div>`;
  return (await files.store(new File([copy], "page.html", { type: "text/html" }))).url;
}

// Where a page saved from a browser came from: the note browsers and SingleFile leave, else the page's own claim.
export function savedAddress(html: string): string {
  const note = /<!--\s*(?:saved from url=\(\d+\)|Page saved with SingleFile\s+url:)\s*(\S+)/i.exec(html.slice(0, 4000))?.[1];
  const doc = new DOMParser().parseFromString(html, "text/html");
  const claimed = [note, doc.querySelector("link[rel='canonical']")?.getAttribute("href"), meta(doc, "og:url")];
  for (const address of claimed) {
    const url = address && absolute(address, "https://invalid/");
    if (url && !url.startsWith("data:") && !url.startsWith("https://invalid/")) return url;
  }
  return "";
}

// Pages hold still behind a dialog of theirs (cookies, sign up) until its scripts let go, which never happens in a copy.
// Written to win over the page's own rules.
const letGo = `:root:root:root, :root:root:root body { overflow: auto !important; }
:root:root:root body { position: relative !important; }
:root:root:root [aria-modal="true"] { display: none !important; }`;

// A page copy as a document for a sandboxed frame: no scripts, nothing fetched (its pictures given as data urls), and
// links opening outside it.
export function pageFrame(page: ReadablePage, pictures: Map<string, string>): string {
  const doc = new DOMParser().parseFromString(`<div>${page.html}</div>`, "text/html");
  for (const img of doc.querySelectorAll<HTMLImageElement>("img[data-mw-src]")) {
    const src = pictures.get(img.dataset.mwSrc!);
    if (src) img.setAttribute("src", src);
  }
  const policy = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:";
  return `<!DOCTYPE html><html class="${escape(page.htmlClass ?? "")}"><head><meta charset="utf-8">`
    + `<meta http-equiv="Content-Security-Policy" content="${policy}"><base target="_blank"><style>${letGo}</style></head>`
    + `<body class="${escape(page.bodyClass ?? "")}">${doc.body.firstElementChild!.innerHTML}</body></html>`;
}

// Keeps an article already read, with its pictures, in the channel's content; its content url.
export async function saveArticle(ctx: Pick<ChannelContext, "webPages" | "files">, read: ReadablePage): Promise<string> {
  const web = ctx.webPages;
  const files = ctx.files;
  if (!files) throw new ShownError("Pages can't be saved here.");
  const doc = new DOMParser().parseFromString(`<article>${read.html}</article>`, "text/html");
  const images = [...doc.querySelectorAll("img")];
  await Promise.all(images.map(async (img, i) => {
    const stored = i < maxSavedPictures ? await storeImage(web, files, img.getAttribute("src") ?? "", `picture-${i}`, maxPreviewBytes) : "";
    img.removeAttribute("src");
    if (stored) img.setAttribute("data-mw-src", stored);
    else img.remove();
  }));
  const header = doc.createElement("header");
  for (const [key, value] of Object.entries({ title: read.title, byline: read.byline, site: read.site, url: read.url })) header.dataset[key] = value;
  doc.body.prepend(header);
  const copy = `<!DOCTYPE html><meta charset="utf-8"><title>${escape(read.title)}</title>${doc.body.innerHTML}`;
  return (await files.store(new File([copy], "page.html", { type: "text/html" }))).url;
}

const escape = (text: string) => text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;" })[c]!);

// A saved copy as savePage wrote it, sanitized again (anyone in the channel could have stored it). Its pictures keep
// their content urls in data-mw-src.
export function openSaved(copy: string): ReadablePage {
  const doc = new DOMParser().parseFromString(copy, "text/html");
  const header = doc.querySelector("header")?.dataset ?? {};
  if (header.kind === "page") {
    return {
      kind: "page", title: header.title ?? doc.title, byline: "", site: header.site ?? "", url: header.url ?? "",
      htmlClass: header.htmlClass ?? "", bodyClass: header.bodyClass ?? "",
      html: sanitizePage(doc.querySelector("[data-mw-page]")?.innerHTML ?? ""),
    };
  }
  return {
    title: header.title ?? doc.title, byline: header.byline ?? "", site: header.site ?? "", url: header.url ?? "",
    html: sanitize(doc.querySelector("article")?.innerHTML ?? ""),
  };
}
