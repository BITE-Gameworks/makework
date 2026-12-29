import { linkContext } from "../core/links";
import { channelLabel, findChannel, workspaceApi, workspaces } from "../core/workspaces";
import { datasetsFor } from "./registry";
import type { ChannelContext } from "./types";

export function channelDatasets(id: string): NonNullable<ChannelContext["datasets"]> {
  return {
    list: () => (workspaces.byId[id]?.channels ?? []).flatMap((c) =>
      Object.entries(datasetsFor(c.type) ?? {}).map(([key, provider]) => ({
        channelId: c.id, key, label: channelLabel(id, c) + " · " + provider.label, widgets: provider.widgets,
      }))),
    async read(channelId, key, categories) {
      const channel = findChannel(id, channelId);
      const providers = channel && datasetsFor(channel.type);
      if (!channel || !providers || !Object.hasOwn(providers, key)) throw new Error("Source channel unavailable.");
      return providers[key].read(linkContext(id, channel), categories);
    },
    watch(channelId, refresh) {
      const channel = findChannel(id, channelId);
      return channel ? workspaceApi(id).plugin(channel.type).onEvent(refresh) : () => {};
    },
  };
}
