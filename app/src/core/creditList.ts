// The credits of channels, with those of the files they take from other channels.
import { creditSourceFor, fileSourceFor } from "../plugins/registry";
import { creditKey, isStated, type Credit } from "./credits";
import { linkContext } from "./links";
import { findChannel } from "./workspaces";

// `where`: the channels it is used in.
export interface FoundCredit extends Credit { where: string[] }
export interface CreditList { credits: FoundCredit[]; unread: string[] }

type Item = NonNullable<Credit["link"]>;
interface Followed { channel: string; credit: Credit; link: Item }
const keyOf = ({ channelId, itemId }: Item) => `${channelId}:${itemId}`;

// `itemId`: only what that timeline, picture or frame is made with. `all`: also what a channel keeps but doesn't use.
export async function listCredits(workspaceId: string, roots: { channelId: number; itemId?: number }[], all = false): Promise<CreditList> {
  const found = new Map<string, FoundCredit>();
  const unread = new Set<string>();
  // Items left to read by channel; null is the whole channel.
  const waiting = new Map<number, Set<number> | null>();
  const read = new Map<number, Set<number> | null>();
  const want = (channelId: number, itemId?: number) => {
    const done = read.get(channelId);
    if (done === null || (itemId !== undefined && done?.has(itemId))) return;
    const items = waiting.get(channelId);
    if (itemId === undefined) waiting.set(channelId, null);
    else if (items !== null) waiting.set(channelId, new Set([...(items ?? []), itemId]));
  };
  for (const root of roots) want(root.channelId, root.itemId);
  const followed: Followed[] = [];
  const add = (credit: Credit, channel: string) => {
    const key = creditKey(credit);
    const known = found.get(key);
    if (!known) found.set(key, { ...credit, where: [channel] });
    else if (!known.where.includes(channel)) known.where.push(channel);
  };

  while (waiting.size) {
    const [channelId, items] = waiting.entries().next().value!;
    waiting.delete(channelId);
    read.set(channelId, items && new Set([...(read.get(channelId) ?? []), ...items]));
    const channel = findChannel(workspaceId, channelId);
    const source = channel && creditSourceFor(channel.type);
    if (!source) continue;
    let credits: Credit[];
    try {
      credits = await source.list(linkContext(workspaceId, channel), { items: items && [...items], all: all && !items });
    } catch (e) {
      console.warn(`The credits of #${channel.name} couldn't be read:`, e);
      unread.add(channel.name);
      continue;
    }
    for (const { link, ...credit } of credits) {
      const from = link && findChannel(workspaceId, link.channelId);
      const follows = !!from && !!creditSourceFor(from.type);
      if (follows) want(link!.channelId, link!.itemId);
      if (follows && !isStated(credit)) followed.push({ channel: channel.name, credit, link: link! });
      else add(credit, channel.name);
    }
  }
  for (const { credit, channel } of await leadingNowhere(workspaceId, followed)) add(credit, channel);
  return { credits: [...found.values()], unread: [...unread] };
}

// The links whose item is gone, or that only lead back to each other: nothing they reach says who made it.
async function leadingNowhere(workspaceId: string, followed: Followed[]): Promise<Followed[]> {
  const ids = new Map<number, Promise<Set<number> | null>>();
  // The items a channel offers, null when it can't say.
  const itemsOf = (channelId: number) => {
    const known = ids.get(channelId);
    if (known) return known;
    const channel = findChannel(workspaceId, channelId)!;
    const listed = Promise.resolve(fileSourceFor(channel.type)?.list(linkContext(workspaceId, channel)))
      .then((items) => (items ? new Set(items.map((item) => item.id)) : null), () => null);
    ids.set(channelId, listed);
    return listed;
  };
  // What each item is made with. An item without any credit or link is the channel's own work.
  const inside = new Map<string, { settled: boolean; links: string[] }>();
  const waiting = followed.map((f) => f.link);
  while (waiting.length) {
    const item = waiting.pop()!;
    if (inside.has(keyOf(item))) continue;
    const entry = { settled: false, links: [] as string[] };
    inside.set(keyOf(item), entry);
    if ((await itemsOf(item.channelId))?.has(item.itemId) === false) continue;
    const channel = findChannel(workspaceId, item.channelId)!;
    const credits = await creditSourceFor(channel.type)!.list(linkContext(workspaceId, channel), { items: [item.itemId], all: false }).catch((): Credit[] => []);
    const links = credits.flatMap(({ link, ...credit }) => {
      const to = link && !isStated(credit) && findChannel(workspaceId, link.channelId);
      return to && creditSourceFor(to.type) ? [link!] : [];
    });
    entry.settled = links.length < credits.length || !credits.length;
    entry.links = links.map(keyOf);
    if (!entry.settled) waiting.push(...links);
  }
  for (let changed = true; changed;) {
    changed = false;
    for (const entry of inside.values()) if (!entry.settled && entry.links.some((key) => inside.get(key)?.settled)) changed = entry.settled = true;
  }
  return followed.filter((f) => !inside.get(keyOf(f.link))!.settled);
}
