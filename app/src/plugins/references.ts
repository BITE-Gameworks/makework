// Other channels' pages for a channel's view (ChannelContext.references), from the plugins that offer a ReferenceSource.
import { ShownError } from "../api/client";
import { channelType } from "../core/channelTypes";
import { fetchedBlob } from "../core/content";
import { linkUrl, openLink } from "../core/links";
import { findCategory, findChannel, workspaceApi, workspaces } from "../core/workspaces";
import { referenceSourceFor } from "./registry";
import type { ChannelContext, ReferenceFrom } from "./types";

export function channelReferences(workspaceId: string): NonNullable<ChannelContext["references"]> {
  const found = (channelId: number) => {
    const channel = findChannel(workspaceId, channelId);
    const source = channel && referenceSourceFor(channel.type);
    if (!source) throw new ShownError("That channel is no longer there.");
    const from: ReferenceFrom = {
      channelId,
      read: (table, where) => workspaceApi(workspaceId).plugin(channel.type).read(table, where),
      content: (ref) => fetchedBlob(workspaceId, ref),
    };
    return { source, from };
  };
  return {
    channels: () => (workspaces.byId[workspaceId]?.channels ?? []).filter((c) => referenceSourceFor(c.type)).map((c) => ({
      id: c.id, name: c.name, category: findCategory(workspaceId, c.categoryId)?.name ?? "", icon: channelType(c.type).icon,
    })),
    async list(channelId, inside) {
      const { source, from } = found(channelId);
      return source.list(from, inside);
    },
    async read(channelId, id) {
      const { source, from } = found(channelId);
      return source.read(from, id);
    },
    watch(channelId, refresh) {
      const channel = findChannel(workspaceId, channelId);
      return channel ? workspaceApi(workspaceId).plugin(channel.type).onEvent(refresh) : () => {};
    },
    open(channelId, id) {
      openLink(linkUrl({ workspaceId, channelId, target: found(channelId).source.link(id) }));
    },
  };
}
