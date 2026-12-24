import { lazyView } from "../../solid";
import type { ClientPlugin } from "../../types";
import { bookmarksIndex, bookmarksSkills } from "./agentSkills";
import { bookmarksCore } from "./plugin";

export const bookmarksPlugin: ClientPlugin = {
  ...bookmarksCore,
  channelViews: { bookmarks: lazyView(() => import("./BookmarksView")) },
  agentSkills: { bookmarks: bookmarksSkills },
  agentIndex: { bookmarks: bookmarksIndex },
};

// The plugin's .mwp, which the workspace shares with members whose app doesn't have it built in.
export async function bookmarksPackage(): Promise<Uint8Array> {
  const { default: url } = await import("virtual:mwp/bookmarks");
  return new Uint8Array(await (await fetch(url)).arrayBuffer());
}
