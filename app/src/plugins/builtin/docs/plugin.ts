// What the built-in plugin and its workspace package (package.ts) share: links, overview, folder layout and what other
// channels read.
import type { ClientPlugin, PluginManifest } from "../../types";
import { listPages } from "./data";
import { docsDisk } from "./disk";
import packageManifest from "./manifest.json";
import { docsOverview } from "./overview";
import { docsReferences } from "./references";
import { listSites, siteTarget, targetSite } from "./sites";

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
  overview: { docs: docsOverview },
  disk: { docs: docsDisk },
  references: { docs: docsReferences },
  links: {
    docs: {
      async resolve(target, ctx) {
        const linked = targetSite(target);
        if (linked) {
          const site = (await listSites(ctx.api, ctx.channel.id))?.find((s) => s.id === linked.id);
          return site ? { title: linked.key ? `${site.title}: ${linked.key}` : site.title, icon: "globe" } : null;
        }
        if (target.kind !== "page") return null;
        const page = (await listPages(ctx.api, ctx.channel.id)).find((p) => p.id === Number(target.id));
        return page ? { title: page.title, icon: "docs-page" } : null;
      },
      async search(query, ctx) {
        const named = (thing: { title: string }) => thing.title.toLowerCase().includes(query);
        const pages = (await listPages(ctx.api, ctx.channel.id)).filter(named).slice(0, 5);
        const sites = ((await listSites(ctx.api, ctx.channel.id)) ?? []).filter(named).slice(0, 5);
        return [
          ...pages.map((p) => ({ kind: "page", id: p.id, title: p.title, icon: "docs-page" })),
          ...sites.map((s) => ({ ...siteTarget(s.id), title: s.title, icon: "globe" })),
        ];
      },
    },
  },
};
