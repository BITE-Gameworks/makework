// Agent skills of docs channels.
import * as Y from "yjs";
import { fromBase64, toBase64 } from "../../../core/liveText";
import { decodeEmoji, encodeEmoji } from "../../../markdown/emoji";
import { claimOrBusy } from "../../../agents/locks";
import { clip, findChannel, rowsOfChannels } from "../../../agents/skillKit";
import type { AgentIndexer, AgentSkill, BotContext } from "../../types";
import { ensureContent, refHash, storedBlob } from "../../../core/content";
import { prepareUpload } from "../../../core/files";
import { plural } from "../../../core/plural";
import { webWarning } from "../../../core/searchResults";
import { webPages } from "../../webPages";
import type { SiteArchive } from "./clone/archive";
import { addPage, addUpdate, updatePage } from "./data";
import { listSites, type SavedSite } from "./sites";

const lower = (value: unknown) => String(value ?? "").trim().toLowerCase();
// ---- docs
type Page = { id: number; title: string; body: string };

async function pages(context: BotContext, channelId: number): Promise<Page[]> {
  return (await context.read("docs", "docs_pages", { channel_id: channelId })).filter((r) => r.deleted !== true)
    .map((r) => ({ id: Number(r.id), title: decodeEmoji(String(r.title ?? "")), body: decodeEmoji(String(r.body ?? "")) }));
}

const findPage = (all: Page[], title: string) => all.find((p) => lower(p.title) === lower(title)) ?? all.find((p) => lower(p.title).includes(lower(title)));

// ---- saved sites
const sitesOf = async (context: BotContext, channelId: number): Promise<SavedSite[]> =>
  (await listSites({ read: (table, where) => context.read("docs", table, where) }, channelId)) ?? [];

function findSite(all: SavedSite[], name: string): SavedSite {
  const wanted = lower(name);
  const found = all.find((s) => lower(s.title) === wanted || lower(s.url) === wanted) ?? all.find((s) => lower(s.title).includes(wanted) || lower(s.url).includes(wanted));
  if (!found) throw new Error(all.length ? `There is no saved site '${name}'. Saved here: ${all.map((s) => s.title).join(", ")}.` : "No site is saved in this channel. Clone one with docs_site_clone.");
  return found;
}

// The last one read stays open: an agent searches a site and then reads several of its pages.
let lastOpened: { ref: string; site: SiteArchive } | null = null;
async function openSite(context: BotContext, saved: SavedSite): Promise<SiteArchive> {
  if (lastOpened?.ref === saved.archive) return lastOpened.site;
  const hash = refHash(saved.archive);
  const blob = hash && await ensureContent(context.workspaceId, hash) ? await storedBlob(hash) : null;
  if (!blob) throw new Error(`The saved pages of '${saved.title}' aren't on this device yet, and no member who has them is online.`);
  const { SiteArchive } = await import("./clone/archive");
  lastOpened = { ref: saved.archive, site: await SiteArchive.open(blob) };
  return lastOpened.site;
}

export const docsSiteSkills: AgentSkill[] = [{
  name: "docs_site_clone",
  description: "Saves a documentation website (HTML pages) into a Write channel (type docs), so members and agents can read and search it without a connection. how_much is page (only that link), section (everything below or beside it, the usual choice) or site (the whole host). It can take minutes. A site already saved from the same link is updated.",
  args: { channel: "string", link: "string", how_much: "string" },
  permissions: ["read:docs", "write:docs", "web"], channelType: "docs",
  async run(context, args, env) {
    const channel = await findChannel(context, String(args.channel), "docs");
    const web = webPages;
    if (!web) throw new Error("Cloning a site needs the desktop app.");
    const [{ cloneSite, lookAt }, { isCloneScope, pageKey }, { keepSite }] = await Promise.all([import("./clone/clone"), import("./clone/scope"), import("./clone/jobs")]);
    const scope = lower(args.how_much) || "section";
    if (!isCloneScope(scope)) throw new Error("how_much is page, section or site.");
    const look = await lookAt(web, String(args.link));
    const site = await cloneSite(web, look, { scope, signal: env.signal });
    const old = (await sitesOf(context, channel.id)).find((s) => s.scope === site.scope && pageKey(s.url) === pageKey(site.url));
    await keepSite(context.write("docs"), (file) => prepareUpload(file, { workspaceId: context.workspaceId }), channel.id, site, { replaces: old?.id, signal: env.signal });
    return `${old ? "Updated" : "Saved"} '${site.title}' in #${channel.name}: ${plural(site.pages, "page")}. ${site.note}`.trim();
  },
}, {
  name: "docs_site_search",
  description: "Searches the pages of a documentation site saved in a Write channel (type docs) and lists the best ones. Read one with docs_site_read.",
  args: { channel: "string", site: "string", query: "string" },
  permissions: ["read:docs"], channelType: "docs", lookup: true,
  async run(context, args) {
    const channel = await findChannel(context, String(args.channel), "docs");
    const site = await openSite(context, findSite(await sitesOf(context, channel.id), String(args.site)));
    const { searchPages } = await import("./clone/search");
    const hits = searchPages(site.info.pages, site.texts(), String(args.query), 12);
    if (!hits.length) return `No page has '${args.query}'.`;
    return [webWarning, ...hits.map((hit, i) => `${i + 1}. ${hit.page.title}\n   ${hit.page.url}\n   ${hit.excerpt}`)].join("\n");
  },
}, {
  name: "docs_site_read",
  description: "Reads one page of a documentation site saved in a Write channel (type docs), by its title or address.",
  args: { channel: "string", site: "string", page: "string" },
  permissions: ["read:docs"], channelType: "docs", lookup: true,
  async run(context, args) {
    const channel = await findChannel(context, String(args.channel), "docs");
    const site = await openSite(context, findSite(await sitesOf(context, channel.id), String(args.site)));
    const { pageKey } = await import("./clone/scope");
    const wanted = lower(args.page);
    const all = site.info.pages.filter((p) => p.file);
    const page = site.pageAt(pageKey(String(args.page).trim())) ?? all.find((p) => lower(p.title) === wanted) ?? all.find((p) => lower(p.title).includes(wanted));
    if (!page?.file) throw new Error(`There is no page '${args.page}' in it. Search it with docs_site_search.`);
    return clip(`${webWarning}\n${page.title}\n${page.url}\n\n${site.text(`${page.file}.md`) || "(the page has no text)"}`);
  },
}];

// Replaces the text of an existing page; when it was edited together before, through the shared text so open pages follow.
async function setBody(context: BotContext, channelId: number, page: Page, newText: string): Promise<void> {
  claimOrBusy(context, channelId, `page:${page.id}`, `The page '${page.title}'`);
  const docs = context.write("docs");
  const updates = (await context.read("docs", "docs_updates", { page_id: page.id })).sort((a, b) => Number(a.id) - Number(b.id));
  if (!updates.length) return void await updatePage(docs, null, page.id, { body: newText });
  const doc = new Y.Doc();
  for (const row of updates) Y.applyUpdate(doc, fromBase64(String(row.data)));
  const text = doc.getText("body");
  const before = Y.encodeStateVector(doc);
  doc.transact(() => {
    text.delete(0, text.length);
    text.insert(0, newText);
  });
  await addUpdate(docs, null, page.id, toBase64(Y.encodeStateAsUpdate(doc, before)), encodeEmoji(newText));
}

export const docsSkills: AgentSkill[] = [{
  name: "docs_list",
  description: "Lists the pages of a Write channel (type docs), and the documentation sites saved in it.",
  args: { channel: "string" },
  permissions: ["read:docs"], channelType: "docs",
  async run(context, args) {
    const channel = await findChannel(context, String(args.channel), "docs");
    const all = await pages(context, channel.id);
    const saved = await sitesOf(context, channel.id);
    return [
      all.length ? all.map((p) => p.title).join("\n") : "The channel has no pages.",
      ...(saved.length ? ["", "Saved sites (docs_site_search and docs_site_read read them):", ...saved.map((s) => `${s.title}, ${plural(s.pages, "page")} from ${s.url}`)] : []),
    ].join("\n");
  },
}, {
  name: "docs_read",
  description: "Reads one page of a Write channel (type docs) by its title.",
  args: { channel: "string", title: "string" },
  permissions: ["read:docs"], channelType: "docs",
  async run(context, args) {
    const channel = await findChannel(context, String(args.channel), "docs");
    const page = findPage(await pages(context, channel.id), String(args.title));
    if (!page) throw new Error(`There is no page '${args.title}'.`);
    return clip(page.body) || "(empty)";
  },
}, {
  name: "docs_write",
  description: "Creates a page in a Write channel (type docs) with markdown text, or replaces the text of the page with that title.",
  args: { channel: "string", title: "string", text: "string" },
  permissions: ["read:docs", "write:docs"], channelType: "docs",
  async run(context, args) {
    const channel = await findChannel(context, String(args.channel), "docs");
    const page = findPage(await pages(context, channel.id), String(args.title));
    if (!page) {
      await addPage(context.write("docs"), null, channel.id, null, String(args.title), String(args.text));
      return `Created the page '${args.title}' in #${channel.name}.`;
    }
    await setBody(context, channel.id, page, String(args.text));
    return `Replaced the text of '${page.title}' in #${channel.name}.`;
  },
}, {
  name: "docs_replace_text",
  description: "Changes part of an existing page: every occurrence of the exact words in find is replaced by replace. Use it for small edits (a number, a name, a sentence) so the rest of the page stays untouched; never rewrite a whole page for a small change.",
  args: { channel: "string", title: "string", find: "string", replace: "string" },
  permissions: ["read:docs", "write:docs"], channelType: "docs",
  async run(context, args) {
    const channel = await findChannel(context, String(args.channel), "docs");
    const page = findPage(await pages(context, channel.id), String(args.title));
    if (!page) throw new Error(`There is no page '${args.title}'.`);
    const find = String(args.find);
    if (!find) throw new Error("Say which text to find.");
    const count = page.body.split(find).length - 1;
    if (count === 0) throw new Error(`The page does not contain "${find}". Read the page and copy the exact words.`);
    await setBody(context, channel.id, page, page.body.split(find).join(String(args.replace)));
    return `Replaced ${count} ${count === 1 ? "occurrence" : "occurrences"} in '${page.title}' of #${channel.name}.`;
  },
}, {
  name: "docs_append",
  description: "Adds markdown text at the end of an existing page (a new section, a log line, a list item), keeping everything already there. Creates the page if it does not exist.",
  args: { channel: "string", title: "string", text: "string" },
  permissions: ["read:docs", "write:docs"], channelType: "docs",
  async run(context, args) {
    const channel = await findChannel(context, String(args.channel), "docs");
    const page = findPage(await pages(context, channel.id), String(args.title));
    if (!page) {
      await addPage(context.write("docs"), null, channel.id, null, String(args.title), String(args.text));
      return `Created the page '${args.title}' in #${channel.name}.`;
    }
    await setBody(context, channel.id, page, `${page.body.trimEnd()}\n\n${String(args.text).trim()}\n`);
    return `Added text at the end of '${page.title}' in #${channel.name}.`;
  },
}];


export const docsIndex: AgentIndexer = {
  permissions: ["read:docs"], noun: "pages", cards: { kind: "page" },
  async items(context, channels) {
    return (await rowsOfChannels(context, "docs", "docs_pages", channels)).map((r) => ({
      channelId: Number(r.channel_id), id: Number(r.id), label: decodeEmoji(String(r.title ?? "")), text: decodeEmoji(String(r.body ?? "")),
    }));
  },
};
