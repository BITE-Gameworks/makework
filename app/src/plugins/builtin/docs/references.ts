// A Write channel's pages and saved sites, read as markdown by other channels (ReferenceSource). An item goes by the
// link that opens it: "page:12", "site:7" and, for a page of a site, "site:7:react.dev/learn".
import { ShownError } from "../../../api/client";
import { createSlices } from "../../../core/breathe";
import { bestFirst, countWords, rankWords, type WordCounts } from "../../../core/textRank";
import { decodeEmoji } from "../../../markdown/emoji";
import type { JsonRow } from "../../../system/data";
import { livingRows } from "../../diskKit";
import type { LinkTarget, ReferenceFrom, ReferenceHit, ReferenceItem, ReferenceSource } from "../../types";
import { tables } from "./data";
import { openSite } from "./openSites";
import { listSites, siteTarget, targetSite, type SavedSite } from "./sites";

const itemId = ({ kind, id }: LinkTarget) => `${kind}:${id}`;
const targetOf = (id: string): LinkTarget => ({ kind: id.slice(0, id.indexOf(":")), id: id.slice(id.indexOf(":") + 1) });
const pageId = (id: unknown) => itemId({ kind: "page", id: Number(id) });

const encoder = new TextEncoder();
const bytes = (text: string) => encoder.encode(text).length;
const named = (title: unknown) => decodeEmoji(String(title ?? "")) || "Untitled";

async function pages({ channelId, read }: ReferenceFrom): Promise<ReferenceItem[]> {
  const under = new Map<number | null, JsonRow[]>();
  for (const row of livingRows(await read(tables.pages, { channel_id: channelId }) as JsonRow[])) {
    const parent = row.parent_id == null ? null : Number(row.parent_id);
    under.set(parent, [...(under.get(parent) ?? []), row]);
  }
  const listed = (parent: number | null): ReferenceItem[] =>
    (under.get(parent) ?? []).sort((a, b) => Number(a.z) - Number(b.z) || a.id - b.id).flatMap((row) => [{
      id: pageId(row.id), parentId: parent === null ? null : pageId(parent), title: named(row.title), icon: "docs-page",
      text: true, size: bytes(decodeEmoji(String(row.body ?? ""))),
    }, ...listed(row.id)]);
  return listed(null);
}

const sites = async ({ channelId, read }: ReferenceFrom) => (await listSites({ read }, channelId)) ?? [];

async function opened(from: ReferenceFrom, site: SavedSite) {
  const archive = await openSite(site.archive, from.content);
  if (!archive) throw new ShownError(`The saved pages of ${site.title} aren't on this device yet, and no member who has them is online.`);
  return archive;
}

async function sitePages(from: ReferenceFrom, site: SavedSite): Promise<ReferenceItem[]> {
  const archive = await opened(from, site);
  const sizes = archive.sizes();
  const ids: string[] = [];
  const taken = new Set<string>();
  return archive.info.pages.map((page, i) => {
    const own = page.file && page.key && !taken.has(page.key);
    if (own) taken.add(page.key!);
    // A label only holds other pages: there is nothing to open, so its place tells it apart.
    ids.push(itemId(siteTarget(site.id, own ? page.key : `#${i}`)));
    return {
      id: ids[i], parentId: page.parent === null ? null : ids[page.parent], title: page.title || page.key || "Untitled", icon: "docs-page",
      text: !!own, ...(own && { size: sizes.get(page.file!) ?? 0 }),
    };
  });
}

const mostHits = 8;
// Pages of a site unpacked together: each time costs a look through the archive's list of files.
const unpackedAtOnce = 10;

// The pages and saved pages that fit the words best. A site that isn't on this device now is left out.
async function search(from: ReferenceFrom, words: readonly string[]): Promise<ReferenceHit[]> {
  const wanted = rankWords(words);
  if (!wanted.length) return [];
  const found: ReferenceHit[] = [];
  const counts: WordCounts[] = [];
  const slices = createSlices();
  const look = async (id: string, title: string, text: string) => {
    found.push({ id, title });
    counts.push(countWords(wanted, title, text));
    if (slices.due()) await slices.rest();
  };
  for (const row of livingRows(await from.read(tables.pages, { channel_id: from.channelId }) as JsonRow[]))
    await look(pageId(row.id), named(row.title), String(row.body ?? ""));
  for (const site of await sites(from)) {
    const archive = await opened(from, site).catch(() => null);
    const pages = new Map((archive?.info.pages ?? []).flatMap((page) => (page.file && page.key ? [[page.key, page] as const] : [])));
    const listed = [...pages.values()];
    for (let i = 0; i < listed.length; i += unpackedAtOnce) {
      const some = listed.slice(i, i + unpackedAtOnce);
      const texts = archive!.pageTexts(some.map((page) => page.file!));
      for (const page of some) await look(itemId(siteTarget(site.id, page.key)), `${site.title}: ${page.title || page.key}`, texts.get(page.file!) ?? "");
      await slices.rest();
    }
  }
  return bestFirst(found, counts, mostHits);
}

export const docsReferences: ReferenceSource = {
  async list(from, inside) {
    const saved = await sites(from);
    if (inside === undefined) {
      const listed = saved.map((site) => ({ id: itemId(siteTarget(site.id)), parentId: null, title: site.title, icon: "globe", text: false, more: true }));
      return [...await pages(from), ...listed];
    }
    const site = saved.find((s) => s.id === targetSite(targetOf(inside))?.id);
    return site ? sitePages(from, site) : [];
  },
  async read(from, id) {
    const target = targetOf(id);
    if (target.kind === "page") {
      const [row] = await from.read(tables.pages, { id: Number(target.id) });
      if (!row || row.deleted === true || Number(row.channel_id) !== from.channelId) return null;
      return { title: named(row.title), text: decodeEmoji(String(row.body ?? "")) };
    }
    const linked = targetSite(target);
    const site = linked?.key && (await sites(from)).find((s) => s.id === linked.id);
    if (!site) return null;
    const archive = await opened(from, site);
    const page = archive.pageAt(linked.key);
    if (!page?.file) return null;
    return { title: `${site.title}: ${page.title || page.key}`, text: archive.text(`${page.file}.md`) ?? "", web: page.url };
  },
  search,
  link: targetOf,
};
