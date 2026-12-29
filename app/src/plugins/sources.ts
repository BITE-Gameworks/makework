// Other channels' files for a channel's view (ChannelContext.sources), from the plugins that offer a FileSource.
import { channelType } from "../core/channelTypes";
import { linkContext, linkUrl, openLink } from "../core/links";
import { canInChannel, findCategory, findChannel, workspaceApi, workspaces } from "../core/workspaces";
import { convert } from "./convert";
import { fileSourceFor, imageEffects } from "./registry";
import { ensureContent, refHash, storedBlob } from "../core/content";
import { ShownError } from "../api/client";
import type { ChannelContext, SourceItem } from "./types";

export function channelSources(workspaceId: string, ownId: number): NonNullable<ChannelContext["sources"]> {
  const found = (channelId: number) => {
    const channel = findChannel(workspaceId, channelId);
    const source = channel && fileSourceFor(channel.type);
    if (!source) throw new Error("That channel is no longer there.");
    return { channel, source };
  };
  return {
    channels: () => (workspaces.byId[workspaceId]?.channels ?? []).flatMap((c) => {
      const source = fileSourceFor(c.type);
      return source ? [{
        id: c.id, name: c.name, category: findCategory(workspaceId, c.categoryId)?.name ?? "", icon: channelType(c.type).icon,
        canAdd: !!source.add && canInChannel(workspaceId, c.id, "edit_content"),
      }] : [];
    }),
    async list(channelId) {
      const { channel, source } = found(channelId);
      return source.list(linkContext(workspaceId, channel));
    },
    async ready(channelId, itemId) {
      const items = new Map<number, SourceItem[]>();
      const itemOf = async (link: { channelId: number; itemId: number }) => {
        if (!items.has(link.channelId)) items.set(link.channelId, await this.list(link.channelId).catch(() => []));
        return items.get(link.channelId)!.find((i) => i.id === link.itemId);
      };
      const item = await itemOf({ channelId, itemId });
      if (!item) throw new ShownError("That file is no longer there.");
      const seen = new Set<string>();
      const waiting = [...(item.uses ?? [])];
      while (waiting.length) {
        const link = waiting.pop()!;
        if (link.channelId === ownId) throw new ShownError(`${item.name} is made from something in this channel, so it can't be used here.`);
        const key = `${link.channelId}:${link.itemId}`;
        if (seen.has(key)) continue;
        seen.add(key);
        waiting.push(...((await itemOf(link))?.uses ?? []));
      }
      if (item.url) return item;
      const { channel, source } = found(channelId);
      if (!source.make) throw new ShownError("That file isn't there yet.");
      return { ...item, url: await source.make({ ...linkContext(workspaceId, channel), convert, imageEffects }, itemId) };
    },
    async remake(channelId, itemId, how) {
      const { channel, source } = found(channelId);
      if (source.remake) return source.remake({ ...linkContext(workspaceId, channel), convert, imageEffects }, itemId, how);
      const item = await this.ready(channelId, itemId);
      const hash = refHash(item.url);
      if (!hash || !(await ensureContent(workspaceId, hash))) throw new ShownError(`${item.name} isn't on this device yet. Try again in a moment.`);
      return new File([await storedBlob(hash) as Blob], item.name, { type: item.mime });
    },
    async add(channelId, file) {
      const { channel, source } = found(channelId);
      if (!source.add) throw new Error(`Files can't be added to ${channel.name}.`);
      const context = linkContext(workspaceId, channel);
      const id = await source.add(context, file);
      return id === null ? null : (await source.list(context)).find((item) => item.id === id) ?? null;
    },
    watch(channelId, refresh) {
      const channel = findChannel(workspaceId, channelId);
      return channel ? workspaceApi(workspaceId).plugin(channel.type).onEvent(refresh) : () => {};
    },
    open(channelId, itemId) {
      openLink(linkUrl({ workspaceId, channelId, target: { kind: found(channelId).source.linkKind, id: itemId } }));
    },
  };
}
