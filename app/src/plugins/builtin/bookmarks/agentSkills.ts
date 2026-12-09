// Agent skills of bookmarks channels.
import { clip, findChannel, rowsOfChannels } from "../../../agents/skillKit";
import type { PluginClient } from "../../../api/client";
import { decodeEmoji } from "../../../markdown/emoji";
import type { AgentIndexer, AgentSkill, BotContext } from "../../types";
import { addLink, addNote, loadLibrary, tagByNames } from "./data";
import { displayTitle, linkFrom, matcher, tables, type Bookmark, type Library } from "./model";

const plugin = "bookmarks";

const reader = (context: BotContext): Pick<PluginClient, "read"> =>
  ({ read: (table, where) => context.read(plugin, table, where as Record<string, string | number | boolean | null>) }) as Pick<PluginClient, "read">;

const line = (library: Library, b: Bookmark) => {
  const tags = b.tagIds.map((id) => library.tags.find((t) => t.id === id)?.name).filter(Boolean).map((n) => `#${n}`).join(" ");
  const extra = [b.kind === "link" ? b.url : b.kind, tags, b.favorite ? "starred" : "", b.archived ? "archived" : ""].filter(Boolean).join(" | ");
  const about = decodeEmoji(b.description || b.note).replace(/\s+/g, " ").slice(0, 200);
  return `- ${decodeEmoji(displayTitle(b))} (${extra})${about ? `\n  ${about}` : ""}`;
};

const tagList = (text: unknown) => String(text ?? "").split(/[\s,]+/).map((t) => t.replace(/^#/, "")).filter(Boolean);

export const bookmarksSkills: AgentSkill[] = [{
  name: "bookmarks_search",
  description: "Searches a bookmarks channel. query has words, #tag, is:starred, is:archived, is:link|note|image, site:host; empty lists the newest.",
  args: { channel: "string", query: "string" },
  permissions: [`read:${plugin}`], channelType: plugin,
  async run(context, args) {
    const channel = await findChannel(context, String(args.channel), plugin);
    const library = await loadLibrary(reader(context), channel.id);
    const query = String(args.query ?? "");
    const found = library.items.filter((b) => (query.includes("is:archived") || !b.archived) && matcher(library, query)(b));
    if (!found.length) return "No bookmarks match.";
    return clip(`${found.length} bookmark${found.length === 1 ? "" : "s"}:\n${found.slice(0, 30).map((b) => line(library, b)).join("\n")}`);
  },
}, {
  name: "bookmarks_add",
  description: "Keeps a link (a web address) or a note in a bookmarks channel, with optional tags (space separated). A link's page is read by a member's app.",
  args: { channel: "string", link_or_note: "string", tags: "string" },
  permissions: [`read:${plugin}`, `write:${plugin}`], channelType: plugin,
  async run(context, args) {
    const channel = await findChannel(context, String(args.channel), plugin);
    const api = context.write(plugin);
    const text = String(args.link_or_note ?? "").trim();
    const link = linkFrom(text);
    const { id } = link ? await addLink(api, channel.id, link) : await addNote(api, channel.id, text);
    const tags = tagList(args.tags);
    const added = tags.length ? await tagByNames(api, id, tags, { create: true }) : [];
    return `Kept the ${link ? "link" : "note"} in #${channel.name}${added.length ? ` with ${added.map((t) => `#${t}`).join(" ")}` : ""}.`;
  },
}, {
  name: "bookmarks_tag",
  description: "Puts tags (space separated) on a bookmark, found by its title or address.",
  args: { channel: "string", bookmark: "string", tags: "string" },
  permissions: [`read:${plugin}`, `write:${plugin}`], channelType: plugin,
  async run(context, args) {
    const channel = await findChannel(context, String(args.channel), plugin);
    const library = await loadLibrary(reader(context), channel.id);
    const wanted = String(args.bookmark ?? "").trim().toLowerCase();
    const found = library.items.filter((b) => b.url.toLowerCase() === wanted || decodeEmoji(displayTitle(b)).toLowerCase() === wanted);
    if (found.length !== 1) throw new Error(found.length ? `Several bookmarks are called '${args.bookmark}'; use the address.` : `No bookmark '${args.bookmark}'.`);
    const added = await tagByNames(context.write(plugin), found[0].id, tagList(args.tags), { create: true });
    return added.length ? `Tagged it ${added.map((t) => `#${t}`).join(" ")}.` : "No tags were given.";
  },
}];

export const bookmarksIndex: AgentIndexer = {
  permissions: [`read:${plugin}`], noun: "bookmarks",
  async items(context, channels) {
    const items = await rowsOfChannels(context, plugin, tables.items, channels);
    return items.filter((r) => r.deleted !== true && r.archived !== true).map((r) => ({
      channelId: Number(r.channel_id), id: Number(r.id), label: decodeEmoji(String(r.title || r.url || r.file_name || "Note")),
      text: [r.url, r.description, r.note, r.excerpt].filter(Boolean).map((t) => decodeEmoji(String(t))).join("\n").slice(0, 1500),
    }));
  },
};
