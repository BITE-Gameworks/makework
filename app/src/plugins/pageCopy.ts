// Copies of web pages kept in a channel (bookmarks' saved pages, a docs channel's saved sites): a page's parts read,
// its article (Mozilla's Readability), and its HTML and styles made safe to show without a connection. The HTML is
// other people's and is always sanitized.
import { Readability, isProbablyReaderable } from "@mozilla/readability";
import DOMPurify from "dompurify";
import { ShownError } from "../api/client";
import { hostName } from "../core/text";

// Cloudflare hides what looks like an email address, also `tool@latest` in a command, until its script shows it: hex
// bytes, each mixed with the first.
export function hiddenAddress(code: string): string {
  const [key, ...bytes] = (code.match(/../g) ?? []).map((pair) => Number.parseInt(pair, 16));
  return new TextDecoder().decode(Uint8Array.from(bytes, (byte) => byte ^ key));
}

export function parsePage(html: string, url: string): Document {
  const doc = new DOMParser().parseFromString(html, "text/html");
  for (const hidden of doc.querySelectorAll("[data-cfemail]")) hidden.replaceWith(hiddenAddress(hidden.getAttribute("data-cfemail")!));
  const base = doc.createElement("base");
  base.href = url;
  doc.head.prepend(base);
  return doc;
}

export const absolute = (href: string, base: string) => {
  try {
    const url = new URL(href, base);
    if (url.protocol === "data:") return href.startsWith("data:image/") ? href : "";
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : "";
  } catch {
    return "";
  }
};

export const squash = (text: string) => text.replace(/\s+/g, " ").trim();

export const escapeHtml = (text: string) => text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;" })[c]!);

export function readArticle(doc: Document) {
  try {
    return new Readability(doc.cloneNode(true) as Document, { charThreshold: 200 }).parse();
  } catch {
    return null;
  }
}

export const sanitizeArticle = (html: string) => DOMPurify.sanitize(html, {
  FORBID_TAGS: ["style", "form", "input", "button", "textarea", "select", "iframe", "object", "embed", "video", "audio", "source"],
  FORBID_ATTR: ["style", "class", "id"],
});

export interface ReadablePage {
  title: string; byline: string; site: string; url: string; html: string;
  // "page": a copy of a whole page, shown in a sandboxed frame, with the classes its html and body had.
  kind?: "article" | "page";
  htmlClass?: string;
  bodyClass?: string;
}

// Why a page couldn't be read, said for people: sites that refuse apps keep refusing.
export function unreadable(e: unknown): ShownError {
  const message = e instanceof Error ? e.message : String(e);
  if (/answered (401|403|429|451|503)/.test(message)) return new ShownError("This site doesn't let apps read its pages.");
  return new ShownError(`The page couldn't be read: ${message}`);
}

// Null when the page isn't an article (an app, a map, a video): Firefox's test for showing its reader view.
export function articleOf(page: { url: string; html: string }): ReadablePage | null {
  const doc = parsePage(page.html, page.url);
  if (!isProbablyReaderable(doc)) return null;
  const read = readArticle(doc);
  if (!read?.content) return null;
  const content = parsePage(`<article>${read.content}</article>`, page.url);
  for (const img of content.querySelectorAll("img")) {
    const src = absolute(img.getAttribute("src") ?? img.getAttribute("data-src") ?? "", page.url);
    img.removeAttribute("srcset");
    if (src) img.setAttribute("src", src);
    else img.remove();
  }
  for (const a of content.querySelectorAll("a[href]")) a.setAttribute("href", absolute(a.getAttribute("href")!, page.url));
  return {
    title: read.title || doc.title, byline: read.byline ?? "", site: read.siteName ?? hostName(page.url), url: page.url,
    html: sanitizeArticle(content.querySelector("article")!.innerHTML),
  };
}

// What a page copy may hold: no scripts, frames, plugins or forms that go anywhere, and its own looks kept (classes,
// ids and inline styles, which articles drop).
export const sanitizePage = (html: string) => DOMPurify.sanitize(html, {
  ADD_TAGS: ["style"],
  FORBID_TAGS: ["script", "noscript", "iframe", "frame", "object", "embed", "base", "meta", "link", "video", "audio", "source", "portal"],
  FORCE_BODY: true,
});

// Stylesheets may only point at data: urls; anything else would be fetched from the web when the copy is shown.
export const offlineCss = (css: string) => css.replace(/@import[^;]*;/gi, "").replace(/url\(\s*(['"]?)(?!data:)[^)'"]*\1\s*\)/gi, "none");

// DOMPurify drops a whole stylesheet with anything like a tag in it: a picture written into it ("<svg ...>"), a comment.
// CSS reads the escape as the same character, except in a condition (width<600px), where a space does.
export const withoutTags = (css: string) => css
  .replace(/@(media|container)[^{;]*/gi, (rule) => rule.replace(/<(?=[\w/!])/g, "< "))
  .replace(/<(?=[\w/!])/g, "\\3c ");

// Pages hold still behind a dialog of theirs (cookies, sign up) until its scripts let go, which never happens in a copy.
// Written to win over the page's own rules.
export const letGoCss = `:root:root:root, :root:root:root body { overflow: auto !important; }
:root:root:root body { position: relative !important; }
:root:root:root [aria-modal="true"] { display: none !important; }`;
