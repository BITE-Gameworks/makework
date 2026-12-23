// What the built-in plugin and its workspace package (package.ts) share: the view, links, overview and folder layout.
import { solidView } from "../../solid";
import type { ClientPlugin, PluginManifest } from "../../types";
import { listPages } from "./data";
import { docsDisk } from "./disk";
import DocsView from "./DocsView";
import packageManifest from "./manifest.json";
import { docsOverview } from "./overview";

export const docsCore: ClientPlugin = {
  manifest: {
    ...(packageManifest as Pick<PluginManifest, "id" | "name" | "version" | "description" | "author" | "minApp" | "data">),
    icon: "channel-docs",
    contributes: {
      channelTypes: [
        { id: "docs", label: "Write", description: "Notes, articles, manuals or a novel, as a tree of pages", icon: "channel-docs", loader: "pages" },
      ],
    },
  },
  channelViews: { docs: solidView(DocsView) },
  overview: { docs: docsOverview },
  disk: { docs: docsDisk },
  links: {
    docs: {
      async resolve(target, ctx) {
        if (target.kind !== "page") return null;
        const page = (await listPages(ctx.api, ctx.channel.id)).find((p) => p.id === Number(target.id));
        return page ? { title: page.title, icon: "docs-page" } : null;
      },
      async search(query, ctx) {
        return (await listPages(ctx.api, ctx.channel.id)).filter((p) => p.title.toLowerCase().includes(query)).slice(0, 5)
          .map((p) => ({ kind: "page", id: p.id, title: p.title, icon: "docs-page" }));
      },
    },
  },
};
