// What the built-in plugin and its workspace package (package.ts) share: the view, links and the tagging bot.
import { decodeEmoji } from "../../../markdown/emoji";
import { solidView } from "../../solid";
import type { ClientPlugin, PluginManifest } from "../../types";
import BookmarksView from "./BookmarksView";
import { loadLibrary } from "./data";
import packageManifest from "./manifest.json";
import { displayTitle, matcher } from "./model";
import { bookmarksShare } from "./share";
import { tagger } from "./tagger";

const iconOf = (kind: string) => (kind === "note" ? "notes" : kind === "image" ? "image" : "channel-bookmarks");

export const bookmarksCore: ClientPlugin = {
  manifest: {
    ...(packageManifest as Pick<PluginManifest, "id" | "name" | "version" | "description" | "author" | "minApp" | "data">),
    icon: "channel-bookmarks",
    contributes: {
      channelTypes: [{
        id: "bookmarks", label: "Bookmarks", description: "Links, notes and pictures worth keeping, tagged and searchable",
        icon: "channel-bookmarks", loader: "list",
      }],
    },
  },
  channelViews: { bookmarks: solidView(BookmarksView) },
  bots: { "bookmark-tagger": tagger },
  share: { bookmarks: bookmarksShare },
  links: {
    bookmarks: {
      async resolve(target, context) {
        if (target.kind !== "bookmark") return null;
        const b = (await loadLibrary(context.api, context.channel.id)).items.find((item) => item.id === Number(target.id));
        return b ? { title: decodeEmoji(displayTitle(b)), detail: b.site || undefined, icon: iconOf(b.kind) } : null;
      },
      async search(query, context) {
        const library = await loadLibrary(context.api, context.channel.id);
        return library.items.filter(matcher(library, query)).slice(0, 5).map((b) => ({
          kind: "bookmark", id: b.id, title: decodeEmoji(displayTitle(b)), detail: b.site || undefined, icon: iconOf(b.kind),
        }));
      },
    },
  },
};
