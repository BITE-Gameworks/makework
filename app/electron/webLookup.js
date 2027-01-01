// Web lookups for agents, bookmarks and saved sites: a search, a page reader that gives back plain text, and a page's
// HTML, an image or a font as they are. Only public http(s) hosts are fetched
// (never the user's own network), redirects are followed by hand and checked each time, and the answer is cut small.
import { lookup as dnsLookupCallback } from "node:dns";
import { lookup as dnsLookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import { Readable } from "node:stream";

const maxBytes = 1_500_000;
const maxImageBytes = 8_000_000;
const maxFontBytes = 3_000_000;
const textAccept = "text/html,text/plain;q=0.9,*/*;q=0.1";
// Many servers send fonts as plain bytes, so what the file starts with decides (`isFont`).
const fontType = /^(font\/|application\/(x-)?font|application\/(octet-stream|vnd\.ms-fontobject|x-woff))|^binary\//i;
const textType = /^(text\/|application\/(xhtml|json|xml))/i;
const maxChars = 6000;
// For what looks for a part of the page itself. src/core/searchResults.ts has the same.
const maxLongChars = 60_000;
const maxRedirects = 4;
const timeoutMs = 12_000;

// An IPv6 address as its eight 16-bit groups. Valid input only (`isIP`).
function ipv6Groups(address) {
  let text = address.toLowerCase().split("%")[0];
  // An IPv4 tail ("::ffff:1.2.3.4") counts as the last two groups.
  const last = text.slice(text.lastIndexOf(":") + 1);
  const dotted = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(last);
  if (dotted) {
    const [a, b, c, d] = dotted.slice(1).map(Number);
    text = `${text.slice(0, text.length - last.length)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head, tail] = text.split("::");
  const groups = (part) => (part ? part.split(":").map((group) => Number.parseInt(group, 16)) : []);
  if (tail === undefined) return groups(head);
  const [start, end] = [groups(head), groups(tail)];
  return [...start, ...new Array(8 - start.length - end.length).fill(0), ...end];
}

// Addresses that lead into a private network or this machine, or aren't for the public internet at all. 198.18.0.0/15
// counts as public: proxies in fake-IP mode (Clash, sing-box, Surge) answer every name from it.
export function isPublicAddress(written) {
  const address = String(written).replace(/^\[|\]$/g, "");
  if (isIP(address) === 4) {
    const [a, b, c] = address.split(".").map(Number);
    return !(a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
      || (a === 100 && b >= 64 && b <= 127) || a >= 224 || (a === 192 && b === 0 && (c === 0 || c === 2))
      || (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113));
  }
  if (isIP(address) === 6) {
    const g = ipv6Groups(address);
    const embedded = () => isPublicAddress(`${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`);
    if (g.slice(0, 5).every((group) => group === 0) && g[5] === 0xffff) return embedded();
    // NAT64: how an IPv6-only network reaches IPv4 sites.
    if (g[0] === 0x64 && g[1] === 0xff9b) return embedded();
    if (g[0] === 0x2002) return isPublicAddress(`${g[1] >> 8}.${g[1] & 255}.${g[2] >> 8}.${g[2] & 255}`);
    // Only global unicast, without Teredo (tunnels to any IPv4 address) or documentation.
    return (g[0] & 0xe000) === 0x2000 && !(g[0] === 0x2001 && (g[1] === 0 || g[1] === 0xdb8));
  }
  return false;
}

export async function publicUrl(text) {
  let url;
  try { url = new URL(text); } catch { return null; }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const host = url.hostname.replace(/^\[|\]$/g, "");
  try {
    const addresses = isIP(host) ? [{ address: host }] : await dnsLookup(host, { all: true });
    if (addresses.length === 0 || !addresses.every((a) => isPublicAddress(a.address))) return null;
  } catch {
    return null;
  }
  return url;
}

const publicHosts = new Map();
const maxPublicHosts = 500;

// Whether the host a page asks for is public, looked up once per host. Only a yes is kept: a name that couldn't be
// looked up may work in a moment.
export function isPublicSite(address) {
  let host;
  try { host = new URL(address).host; } catch { return Promise.resolve(false); }
  let known = publicHosts.get(host);
  if (!known) {
    known = publicUrl(address).then((url) => url !== null);
    publicHosts.set(host, known);
    if (publicHosts.size > maxPublicHosts) publicHosts.delete(publicHosts.keys().next().value);
    void known.then((ok) => ok || publicHosts.delete(host));
  }
  return known;
}

// `fetch` with redirects followed by hand, each one checked; a Response either way.
export async function followPublic(fetch, address, init = {}, maxHops = 4) {
  let target = address;
  for (let hop = 0; hop <= maxHops; hop++) {
    if (!(await publicUrl(target))) return new Response("Blocked", { status: 403 });
    let upstream;
    try {
      upstream = await fetch(target, { ...init, redirect: "manual" });
    } catch {
      return new Response("Unreachable", { status: 502 });
    }
    const next = upstream.status >= 300 && upstream.status < 400 ? upstream.headers.get("location") : null;
    if (!next) return upstream;
    await upstream.body?.cancel();
    target = new URL(next, target).toString();
  }
  return new Response("Too many redirects", { status: 502 });
}

// For `net.connect` and `http.request`: refuses a name with any address that isn't public.
export function publicLookup(host, options, callback) {
  dnsLookupCallback(host, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error);
    if (!addresses.length || !addresses.every((a) => isPublicAddress(a.address))) return callback(new Error("That address is not a public website."));
    if (options.all) callback(null, addresses);
    else callback(null, addresses[0].address, addresses[0].family);
  });
}

// WOFF2, WOFF, OpenType and TrueType files by their first bytes.
export const isFont = (bytes) => ["wOF2", "wOFF", "OTTO", "true", "\0\x01\0\0"].includes(Buffer.from(bytes.subarray(0, 4)).toString("latin1"));

const noBody = new Set([101, 204, 205, 304]);

// One request that checks the addresses as it connects, so a name can't turn private after an earlier check. Node's own
// connection, since Chromium's (net.fetch) can't take a lookup. Redirects are the caller's.
export function connectPublic(address, { headers, signal } = {}) {
  const { request } = address.startsWith("https:") ? https : http;
  return new Promise((resolve, reject) => {
    const outgoing = request(address, { headers, signal, lookup: publicLookup }, (incoming) => {
      const answer = new Headers();
      for (let i = 0; i < incoming.rawHeaders.length; i += 2) answer.append(incoming.rawHeaders[i], incoming.rawHeaders[i + 1]);
      const empty = noBody.has(incoming.statusCode);
      if (empty) incoming.resume();
      resolve(new Response(empty ? null : Readable.toWeb(incoming), { status: incoming.statusCode, headers: answer }));
    });
    outgoing.on("error", reject);
    outgoing.end();
  });
}

const entities = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " " };
const isCharacter = (code) => (code >= 32 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff)) || code === 9 || code === 10;

// In one pass, so a page about HTML keeps what it shows.
const decoded = (text) => text.replace(/&(?:#x([\da-f]{1,6})|#(\d{1,7})|(amp|lt|gt|quot|apos|nbsp));/gi, (_, hex, decimal, name) => {
  if (name) return entities[name.toLowerCase()];
  const code = hex ? Number.parseInt(hex, 16) : Number(decimal);
  if (code === 0xa0) return " ";
  return isCharacter(code) ? String.fromCodePoint(code) : "";
});

const hiddenTag = /<!--|-->|<\/(script|style|noscript|svg|head)\b[^<>]*>|<(script|style|noscript|svg|head)\b/gi;

// Without what no reader sees. In one pass: a pattern for whole elements starts over at each one that is never closed.
function visible(html) {
  const tags = [...html.matchAll(hiddenTag)].map(({ 0: tag, 1: closed, 2: opened, index }) =>
    ({ name: (closed ?? opened ?? "comment").toLowerCase(), closes: !!closed || tag === "-->", index, end: index + tag.length }));
  const lastClosed = new Map(tags.filter(({ closes }) => closes).map(({ name, index }) => [name, index]));
  let text = "", from = 0, open = null;
  for (const { name, closes, index, end } of tags) {
    if (!open) {
      if (!closes && lastClosed.get(name) > index) open = { name, index };
    } else if (closes && name === open.name) {
      text += `${html.slice(from, open.index)} `;
      from = end;
      open = null;
    }
  }
  return text + html.slice(from);
}

const maxHeadingChars = 300;
// A page with more headings and code blocks than this is made by a program.
const maxMarks = 5000;
const fence = "```";

function markedCode(html) {
  const lines = html.replace(/<\/(?:div|li|p|tr)>\n?|<br\s*\/?>/gi, "\n").replace(/<[^<>]+>/g, "");
  const code = decoded(lines).replace(/\r/g, "").replace(/^\s*\n/, "").trimEnd();
  return `${fence}\n${code.replaceAll(fence, "'''")}\n${fence}`;
}

// Puts headings and code blocks aside as Markdown has them: `aside` gives what stands for one meanwhile.
function takeMarks(html, aside) {
  let text = "", from = 0, open = null, taken = 0;
  for (const { 0: tag, 1: closing, 2: named, index } of html.matchAll(/<(\/?)(pre|h[1-6])\b[^<>]*>/gi)) {
    const name = named.toLowerCase(), end = index + tag.length;
    if (!closing) {
      if (open?.name !== "pre") open = { name, index, end };
    } else if (open?.name === name) {
      const inside = html.slice(open.end, index);
      const heading = () => `${"#".repeat(Number(name[1]))} ${htmlToText(inside).replace(/\s+/g, " ").slice(0, maxHeadingChars)}`;
      text += html.slice(from, open.index) + aside(name === "pre" ? markedCode(inside) : heading());
      from = end;
      open = null;
      if (++taken >= maxMarks) break;
    }
  }
  return text + html.slice(from);
}

// `marked`: with its headings, and code blocks as they are laid out, for what looks for a part of the page.
export function htmlToText(html, { marked = false } = {}) {
  const taken = [];
  const source = visible(String(html).replaceAll("\0", ""));
  const text = decoded((marked ? takeMarks(source, (part) => `\n\n\0${taken.push(part) - 1}\0\n\n`) : source)
    .replace(/<\/(p|div|li|h\d|tr|br|section|article)>|<br\s*\/?>/gi, "\n")
    .replace(/<[^<>]+>/g, " "))
    .replace(/[ \t\f\r]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return marked ? text.replace(/\0(\d+)\0/g, (_, at) => taken[Number(at)]) : text;
}

// Results of DuckDuckGo's plain page: title, address and snippet.
export function parseSearchResults(html) {
  const results = [];
  const blocks = String(html).split(/class="result__a"/).slice(1);
  for (const block of blocks) {
    const link = /href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(block);
    if (!link) continue;
    let url = link[1].replaceAll("&amp;", "&");
    const wrapped = /[?&]uddg=([^&]+)/.exec(url);
    if (wrapped) url = decodeURIComponent(wrapped[1]);
    if (url.startsWith("//")) url = `https:${url}`;
    if (!/^https?:\/\//.test(url)) continue;
    const snippet = /class="result__snippet"[^>]*>([\s\S]*?)<\/a>/.exec(block);
    results.push({ title: htmlToText(link[2]), url, snippet: snippet ? htmlToText(snippet[1]) : "" });
    if (results.length >= 8) break;
  }
  return results;
}

// Results of Bing's page (the fallback when DuckDuckGo asks for a challenge): its links wrap the address in base64.
export function parseBingResults(html) {
  const results = [];
  for (const block of String(html).split(/<li class="b_algo"/).slice(1)) {
    const link = /<h2[^>]*><a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(block);
    if (!link) continue;
    let url = link[1].replaceAll("&amp;", "&");
    const wrapped = /[?&]u=a1([^&]+)/.exec(url);
    if (wrapped) {
      try { url = Buffer.from(wrapped[1].replaceAll("-", "+").replaceAll("_", "/"), "base64").toString("utf8"); } catch { continue; }
    }
    if (!/^https?:\/\//.test(url)) continue;
    const snippet = /<p[^>]*>([\s\S]*?)<\/p>/.exec(block);
    results.push({ title: htmlToText(link[2]), url, snippet: snippet ? htmlToText(snippet[1]) : "" });
    if (results.length >= 8) break;
  }
  return results;
}

// `fetch` reads what agents ask for; `searchFetch` (default the same) asks the search engines, whose addresses are fixed.
export function createLookup({ fetch, searchFetch = fetch, resolve = (host) => dnsLookup(host, { all: true }) }) {
  async function checkUrl(text) {
    let url;
    try { url = new URL(text); } catch { throw new Error("That is not a web address."); }
    if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("Only http and https addresses can be opened.");
    if (url.username || url.password) throw new Error("Addresses with a login are not opened.");
    const host = url.hostname.replace(/^\[|\]$/g, "");
    const addresses = isIP(host) ? [{ address: host }] : await resolve(host).catch(() => []);
    if (!addresses.length || !addresses.every((a) => isPublicAddress(a.address))) throw new Error("That address is not a public website.");
    return url;
  }

  async function get(text, request = fetch, { accept = textAccept, allowed = textType, limit = maxBytes, what = "a text page" } = {}) {
    let url = await checkUrl(text);
    for (let hops = 0; hops <= maxRedirects; hops++) {
      const response = await request(url.toString(), {
        redirect: "manual", signal: AbortSignal.timeout(timeoutMs),
        headers: { "User-Agent": "Mozilla/5.0 (compatible; MakeWorkBot/1.0)", Accept: accept },
      });
      if (response.status >= 300 && response.status < 400 && response.headers.get("location")) {
        url = await checkUrl(new URL(response.headers.get("location"), url).toString());
        continue;
      }
      if (!response.ok) throw new Error(`The site answered ${response.status}.`);
      const type = response.headers.get("content-type") ?? "";
      if (type && !allowed.test(type)) throw new Error(`That is not ${what} (${type.split(";")[0]}).`);
      const reader = response.body.getReader();
      const chunks = [];
      let size = 0;
      while (size < limit) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        size += value.byteLength;
      }
      await reader.cancel().catch(() => {});
      if (size >= limit && allowed !== textType) throw new Error(`That is more than ${Math.round(limit / 1e6)} MB.`);
      const bytes = Buffer.concat(chunks);
      return { url: url.toString(), type, bytes, body: allowed === textType ? new TextDecoder().decode(bytes) : "" };
    }
    throw new Error("Too many redirects.");
  }

  return {
    async read(address, { long = false } = {}) {
      const page = await get(address);
      const text = /html|xml/i.test(page.type) || /^\s*</.test(page.body) ? htmlToText(page.body, { marked: long }) : page.body;
      const most = long ? maxLongChars : maxChars;
      return { url: page.url, text: text.slice(0, most), truncated: text.length > most };
    },
    // A page's HTML as the site sends it (cut at maxBytes), for previews and saved copies.
    async page(address) {
      const page = await get(address);
      return { url: page.url, type: page.type.split(";")[0], html: page.body };
    },
    async image(address) {
      const image = await get(address, fetch, { accept: "image/*", allowed: /^image\//i, limit: maxImageBytes, what: "an image" });
      return { url: image.url, type: image.type.split(";")[0], bytes: new Uint8Array(image.bytes) };
    },
    // A web font, for saved copies of pages.
    async font(address) {
      const font = await get(address, fetch, { accept: "font/*,*/*;q=0.1", allowed: fontType, limit: maxFontBytes, what: "a font" });
      if (!isFont(font.bytes)) throw new Error("That is not a font.");
      return { url: font.url, bytes: new Uint8Array(font.bytes) };
    },
    async search(query) {
      const text = String(query).trim().slice(0, 200);
      if (!text) throw new Error("Give something to search for.");
      const found = parseSearchResults((await get(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(text)}`, searchFetch).catch(() => ({ body: "" }))).body);
      if (found.length) return found;
      return parseBingResults((await get(`https://www.bing.com/search?q=${encodeURIComponent(text)}`, searchFetch)).body);
    },
  };
}
