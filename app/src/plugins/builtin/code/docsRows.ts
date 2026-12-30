// The rows of the Docs panel's tree: what the AI found, by topic, then the linked channels, their pages and saved sites, and
// the headings of the pages.
import { bytesPerToken } from "../../../core/llm";
import type { Section } from "../../../markdown/sections";
import type { ReferenceChannel, ReferenceItem } from "../../types";
import { itemKey, markOf, tickKey, type Mark, type Tick } from "./docsChoice";
import { tokensOf, type Passage } from "./docsPassages";
import type { Topic } from "./docsTopics";

export interface DocsRow {
  // Unique in the tree; what is folded out is remembered by it.
  key: string;
  depth: number;
  title: string;
  // Missing for a heading.
  icon?: string;
  // Whether what is in it shows. Missing for what holds nothing.
  open?: boolean;
  // Its box, and what a press on that ticks. Missing for what only holds others.
  mark?: Mark;
  tick?: Tick;
  // About how much a model reads.
  tokens?: number;
  // Its channel and item (a heading's is its page). Missing for a remark in place of rows.
  channel?: number;
  item?: string;
  loading?: boolean;
  // What a passage in a list is part of.
  from?: string;
  // A passage the AI found, and whether it goes along now.
  found?: Passage;
  sent?: boolean;
  // The key of a topic, and how often it came up lately.
  topic?: string;
  uses?: number;
}

export interface DocsTree {
  channels: readonly ReferenceChannel[];
  // What a channel lists, or what is in an item with `more` (`inside`): undefined while it is read.
  listed(channel: number, inside?: string): readonly ReferenceItem[] | Error | undefined;
  // The sections of a page: undefined while they aren't known.
  sections(channel: number, item: string): readonly Section[] | Error | undefined;
  unfolded(key: string): boolean;
  ticks: readonly Tick[];
  // Shows only the pages with this in their title, with what they are in. "" shows all.
  query: string;
}

export const channelKey = (id: number): string => String(id);
export const rowKey = (channel: number, item: string): string => itemKey({ channel, item });

export const remark = (inside: string, depth: number, title: string): DocsRow => ({ key: `${inside}\tremark`, depth, title });
const loading = (inside: string, depth: number): DocsRow => ({ ...remark(inside, depth, "Loading..."), loading: true });

function byParent(items: readonly ReferenceItem[]): Map<string | null, ReferenceItem[]> {
  const under = new Map<string | null, ReferenceItem[]>();
  for (const item of items) {
    const list = under.get(item.parentId);
    if (list) list.push(item);
    else under.set(item.parentId, [item]);
  }
  return under;
}

export function docsRows({ channels, listed, sections, unfolded, ticks, query }: DocsTree): DocsRow[] {
  const wanted = query.trim().toLowerCase();
  const ticked = new Map<string, Tick[]>();
  for (const tick of ticks) ticked.set(itemKey(tick), [...(ticked.get(itemKey(tick)) ?? []), tick]);

  function headings(page: Tick, parts: readonly Section[], depth: number): DocsRow[] {
    return parts.flatMap(({ key: section, title, text, inside }) => {
      const tick = { ...page, section };
      const key = tickKey(tick);
      const open = inside.length ? unfolded(key) : undefined;
      return [{
        key, depth, title, open, mark: markOf(ticked.get(itemKey(page)) ?? [], section, inside), tick, tokens: tokensOf(text), channel: page.channel, item: page.item,
      }, ...(open ? headings(page, inside, depth + 1) : [])];
    });
  }

  // A page with its headings, then the pages under it (`kids`, empty while it is folded).
  function pageRows(channel: number, page: ReferenceItem, depth: number, kids: DocsRow[]): DocsRow[] {
    const tick: Tick = { channel, item: page.id, section: null, title: page.title };
    const key = itemKey(tick);
    const found = sections(channel, page.id);
    const parts = found instanceof Error ? [] : found ?? [];
    const own = () => {
      if (!found) return [loading(key, depth + 1)];
      if (found instanceof Error) return [remark(key, depth + 1, found.message)];
      return parts.length || kids.length ? headings(tick, parts, depth + 1) : [remark(key, depth + 1, "It has no headings.")];
    };
    return [{
      key, depth, title: page.title, icon: page.icon, open: unfolded(key) || kids.length > 0, mark: markOf(ticked.get(key) ?? [], null, parts), tick,
      ...(page.size !== undefined && { tokens: Math.ceil(page.size / bytesPerToken) }), channel, item: page.id,
    }, ...(unfolded(key) ? own() : []), ...kids];
  }

  function rowsIn(channel: number, inside: string | undefined, depth: number): DocsRow[] {
    const items = listed(channel, inside);
    const here = rowKey(channel, inside ?? "");
    if (!items) return [loading(here, depth)];
    if (items instanceof Error) return [remark(here, depth, items.message)];
    const under = byParent(items);
    const rowsUnder = (parent: string | null, at: number): DocsRow[] => (under.get(parent) ?? []).flatMap((item) => {
      const key = rowKey(channel, item.id);
      const open = !!wanted || unfolded(key);
      const kids = open ? [...rowsUnder(item.id, at + 1), ...(item.more ? rowsIn(channel, item.id, at + 1) : [])] : [];
      if (wanted && !kids.length && !item.title.toLowerCase().includes(wanted)) return [];
      if (item.text) return pageRows(channel, item, at, kids);
      const holdsOthers = item.more || under.has(item.id);
      return [{ key, depth: at, title: item.title, icon: item.icon, ...(holdsOthers && { open }), channel, item: item.id }, ...kids];
    });
    const rows = rowsUnder(null, depth);
    if (rows.length || (wanted && inside !== undefined)) return rows;
    return [remark(here, depth, wanted ? "No matches." : "No pages yet.")];
  }

  return channels.flatMap(({ id, name, icon }) => {
    const key = channelKey(id);
    const open = !!wanted || unfolded(key);
    return [{ key, depth: 0, title: name, icon, open, channel: id }, ...(open ? rowsIn(id, undefined, 1) : [])];
  });
}

// Channel 0 is none: topics are in no channel, nor are pages of the web.
export const noChannel = 0;

// A passage by itself, with what it is part of.
export function passageRow(passage: Passage, depth: number, on: boolean): DocsRow {
  const { key, tick, at, from, tokens } = passage;
  const parts = from.split(" > ");
  const title = parts.pop()!;
  const { channel, item } = tick ?? at ?? { channel: noChannel, item: undefined };
  return { key, depth, title, from: parts.join(" > "), mark: on ? "on" : "off", tick, tokens, channel, item, ...(!tick && { found: passage, icon: passage.web ? "globe" : "docs-page" }) };
}

export const topicKey = (topic: string): string => `topic/${topic}`;

export interface FoundDocs {
  topics: readonly Topic[];
  // What there is on a topic: undefined while it is looked up.
  passages(topic: string): readonly Passage[] | undefined;
  // What goes along now.
  sent: readonly { topic: string; passage: Passage }[];
  unfolded(key: string): boolean;
  leftOut: readonly string[];
}

export function topicRows({ topics, passages, sent, unfolded, leftOut }: FoundDocs, depth: number): DocsRow[] {
  const out = new Set(leftOut);
  return topics.flatMap(({ key: topic, name, used }) => {
    const key = topicKey(topic), open = unfolded(key);
    const now = sent.filter((one) => one.topic === topic).map(({ passage }) => passage);
    const row: DocsRow = { key, depth, title: name, icon: "tag", open, channel: noChannel, topic, uses: Math.max(1, Math.round(used)), sent: now.length > 0 };
    if (!open) return [row];
    const all = passages(topic);
    const others = all?.filter((passage) => !now.some((one) => one.key === passage.key)) ?? [];
    const rows = [...now, ...others].map((passage) => ({ ...passageRow(passage, depth + 1, !out.has(passage.key)), key: `${key}/${passage.key}`, sent: now.includes(passage) }));
    return [row, ...rows, ...(all ? [] : [loading(key, depth + 1)]), ...(all && !rows.length ? [remark(key, depth + 1, "Nothing that helps.")] : [])];
  });
}
