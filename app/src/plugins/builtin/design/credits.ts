// What a design is made with: its pictures' credits, and the work of other channels they show.
import { isStated, mergeCredits, type Credit } from "../../../core/credits";
import { parseLink } from "../../../core/linkText";
import type { CreditSource } from "../../types";
import { listNodes } from "./data";
import type { DesignNode } from "./model";

// Named, and with the channel's work it shows, to keep with a picture made of it.
export function imageCredits(n: Pick<DesignNode, "name" | "props">): Credit[] {
  const from = n.props.source ? parseLink(n.props.source) : null;
  const link = from?.target ? { link: { channelId: from.channelId, itemId: Number(from.target.id) } } : {};
  const { credits } = n.props;
  return credits.length ? credits.map((c) => ({ title: n.name, ...link, ...c })) : [{ title: n.name, ...link }];
}

// What these layers show: what is in them, the components they copy and the frames of their atlases.
function shownIn(nodes: DesignNode[], ids: number[]): DesignNode[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const inside = new Map<number | null, DesignNode[]>();
  for (const n of nodes) inside.set(n.parentId, [...(inside.get(n.parentId) ?? []), n]);
  const seen = new Set<DesignNode>();
  const waiting = [...ids];
  while (waiting.length) {
    const node = byId.get(waiting.pop()!);
    if (!node || seen.has(node)) continue;
    seen.add(node);
    const { instanceOf, atlas } = node.props;
    waiting.push(...(inside.get(node.id) ?? []).map((n) => n.id), ...(instanceOf === null ? [] : [instanceOf]), ...(atlas?.sources ?? []));
  }
  return [...seen];
}

export const designCredits: CreditSource = {
  async list({ api, channel }, { items }) {
    const nodes = await listNodes(api, channel.id);
    const pictures = new Map<string, Credit[]>();
    for (const n of items ? shownIn(nodes, items) : nodes) {
      if (n.kind !== "image" || !n.url) continue;
      const own = imageCredits(n);
      const known = pictures.get(n.url);
      // The same picture placed again without its credits is still the credited one.
      if (!known || own.some(isStated)) pictures.set(n.url, mergeCredits(known?.some(isStated) ? known : [], own));
    }
    return mergeCredits(...pictures.values());
  },
};
