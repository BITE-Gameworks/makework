// The credits of channels, with those of the files they take from other channels.
import { creditSourceFor } from "../plugins/registry";
import { creditKey, isStated, type Credit } from "./credits";
import { linkContext } from "./links";
import { findChannel } from "./workspaces";

// `where`: the channels it is used in.
export interface FoundCredit extends Credit { where: string[] }
export interface CreditList { credits: FoundCredit[]; unread: string[] }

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
      if (follows && !isStated(credit)) continue;
      const key = creditKey(credit);
      const known = found.get(key);
      if (!known) found.set(key, { ...credit, where: [channel.name] });
      else if (!known.where.includes(channel.name)) known.where.push(channel.name);
    }
  }
  return { credits: [...found.values()], unread: [...unread] };
}
