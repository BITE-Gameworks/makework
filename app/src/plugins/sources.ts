// Other channels' files for a channel's view (ChannelContext.sources), from the plugins that offer a FileSource.
import { channelType } from "../core/channelTypes";
import { linkContext, linkUrl, openLink } from "../core/links";
import { canInChannel, findCategory, findChannel, workspaceApi, workspaces } from "../core/workspaces";
import { fileSourceFor } from "./registry";
import type { ChannelContext } from "./types";

export function channelSources(workspaceId: string): NonNullable<ChannelContext["sources"]> {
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
