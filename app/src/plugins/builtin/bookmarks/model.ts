// A bookmarks channel's rows as the view and agents use them, and how a search is read.
import type { ApiValue } from "../../../api/types";

export const tables = {
  items: "makework_bookmarks_items",
  tags: "makework_bookmarks_tags",
  itemTags: "makework_bookmarks_item_tags",
  lists: "makework_bookmarks_lists",
  listItems: "makework_bookmarks_list_items",
} as const;

export type Row = Record<string, ApiValue>;
export type Kind = "link" | "note" | "image";
// Whether a link's page was read for its preview: "" waits, "ok" was read, "failed" couldn't be.
export type Fetched = "" | "ok" | "failed";

export interface Bookmark {
  id: number;
  kind: Kind;
  url: string;
  title: string;
  description: string;
  note: string;
  // Some of the page's text, for search and tagging.
  excerpt: string;
  site: string;
  // Content urls of the page's preview image and icon.
  image: string;
  icon: string;
  // A picture bookmark's file.
  file: { url: string; name: string; mime: string; thumb: string | null; width: number | null; height: number | null } | null;
  // Content url of the page's readable copy.
  saved: string;
  savedAt: string;
  fetched: Fetched;
  favorite: boolean;
  archived: boolean;
  autoTagged: boolean;
  authorId: number;
  createdAt: string;
  updatedAt: string;
  tagIds: number[];
  // Tags a bot gave, a subset of tagIds.
  autoTagIds: number[];
  listIds: number[];
}

export interface Tag { id: number; name: string; color: string }
export interface BookList { id: number; name: string; z: number }
export interface Library { items: Bookmark[]; tags: Tag[]; lists: BookList[] }

export const emptyLibrary = (): Library => ({ items: [], tags: [], lists: [] });

const text = (value: ApiValue | undefined) => (value === null || value === undefined ? "" : String(value));
const number = (value: ApiValue | undefined) => (value === null || value === undefined || value === "" ? null : Number(value));
export const live = (row: Row) => row.deleted !== true;

export function bookmarkFrom(row: Row, tagsOf: Map<number, { ids: number[]; auto: number[] }>, listsOf: Map<number, number[]>): Bookmark {
  const id = Number(row.id);
  const kind = (["link", "note", "image"].includes(text(row.kind)) ? text(row.kind) : "link") as Kind;
  const file = text(row.file);
  return {
    id, kind, url: text(row.url), title: text(row.title), description: text(row.description), note: text(row.note),
    excerpt: text(row.excerpt), site: text(row.site), image: text(row.image), icon: text(row.icon),
    file: file ? { url: file, name: text(row.file_name), mime: text(row.mime), thumb: text(row.thumb) || null, width: number(row.width), height: number(row.height) } : null,
    saved: text(row.saved), savedAt: text(row.saved_at), fetched: (["ok", "failed"].includes(text(row.fetched)) ? text(row.fetched) : "") as Fetched,
    favorite: row.favorite === true, archived: row.archived === true, autoTagged: row.auto_tagged === true,
    authorId: Number(row.author_id ?? 0), createdAt: text(row.created_at), updatedAt: text(row.updated_at) || text(row.created_at),
    tagIds: tagsOf.get(id)?.ids ?? [], autoTagIds: tagsOf.get(id)?.auto ?? [], listIds: listsOf.get(id) ?? [],
  };
}

export function libraryFrom(rows: { items: Row[]; tags: Row[]; itemTags: Row[]; lists: Row[]; listItems: Row[] }): Library {
  const tags = rows.tags.filter(live).map((t) => ({ id: Number(t.id), name: text(t.name), color: text(t.color) }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const lists = rows.lists.filter(live).map((l) => ({ id: Number(l.id), name: text(l.name), z: Number(l.z) || 0 }))
    .sort((a, b) => a.z - b.z || a.id - b.id);
  const tagIds = new Set(tags.map((t) => t.id));
  const listIds = new Set(lists.map((l) => l.id));
  const tagsOf = new Map<number, { ids: number[]; auto: number[] }>();
  for (const r of rows.itemTags) {
    const tag = Number(r.tag_id);
    if (!tagIds.has(tag)) continue;
    const entry = tagsOf.get(Number(r.item_id)) ?? { ids: [], auto: [] };
    if (entry.ids.includes(tag)) continue;
    entry.ids.push(tag);
    if (r.auto === true) entry.auto.push(tag);
    tagsOf.set(Number(r.item_id), entry);
  }
  const listsOf = new Map<number, number[]>();
  for (const r of rows.listItems) {
    const list = Number(r.list_id);
    if (!listIds.has(list)) continue;
    const entry = listsOf.get(Number(r.item_id)) ?? [];
    if (!entry.includes(list)) listsOf.set(Number(r.item_id), [...entry, list]);
  }
  const items = rows.items.filter(live).map((r) => bookmarkFrom(r, tagsOf, listsOf))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id - a.id);
  return { items, tags, lists };
}

// The address a link shows as: its host without "www.".
export function siteOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

// A typed address, with https:// added to a bare host, or null when it isn't one.
export function linkFrom(typed: string): string | null {
  const value = typed.trim();
  if (!value || /\s/.test(value)) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(value) ? value : /^[\w-]+(\.[\w-]+)+(:\d+)?(\/|$|\?|#)/.test(value) ? `https://${value}` : null;
  if (!withScheme) return null;
  try {
    const url = new URL(withScheme);
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

export const displayTitle = (b: Bookmark): string =>
  b.title || (b.kind === "note" ? b.note.split("\n").find((line) => line.trim())?.replace(/^#+\s*/, "").slice(0, 120) ?? "Note" : b.kind === "image" ? b.file?.name ?? "Picture" : b.site || b.url);

// A search: words match the text, `#tag` needs the tag (`-#tag` leaves it out), `is:favorite`, `is:archived`,
// `is:link|note|image|saved`, `site:host`.
export function matcher(library: Library, query: string): (b: Bookmark) => boolean {
  const tagByName = new Map(library.tags.map((t) => [t.name.toLowerCase(), t.id]));
  const tests: ((b: Bookmark, haystack: () => string) => boolean)[] = [];
  for (const raw of query.toLowerCase().match(/-?"[^"]*"|\S+/g) ?? []) {
    const negate = raw.startsWith("-") && raw.length > 1;
    const token = (negate ? raw.slice(1) : raw).replace(/^"|"$/g, "");
    if (!token) continue;
    let test: (b: Bookmark, haystack: () => string) => boolean;
    if (token.startsWith("#") && token.length > 1) {
      const id = tagByName.get(token.slice(1));
      test = (b) => id !== undefined && b.tagIds.includes(id);
    } else if (token.startsWith("is:")) {
      const what = token.slice(3);
      test = (b) => (what === "favorite" || what === "fav" || what === "starred" ? b.favorite
        : what === "archived" ? b.archived : what === "saved" ? !!b.saved : b.kind === what);
    } else if (token.startsWith("site:")) {
      const site = token.slice(5);
      test = (b) => b.site.includes(site);
    } else {
      test = (_b, haystack) => haystack().includes(token);
    }
    tests.push(negate ? (b, h) => !test(b, h) : test);
  }
  const tagNames = new Map(library.tags.map((t) => [t.id, t.name]));
  return (b) => {
    let cached: string | null = null;
    const haystack = () => (cached ??= [b.title, b.url, b.description, b.note, b.excerpt, b.site, b.file?.name ?? "",
      ...b.tagIds.map((id) => `#${tagNames.get(id) ?? ""}`)].join("\n").toLowerCase());
    return tests.every((t) => t(b, haystack));
  };
}

// Whether a search asks about archived bookmarks itself, so the view doesn't hide them.
export const asksArchived = (query: string): boolean => /(^|\s)-?is:archived\b/i.test(query);
