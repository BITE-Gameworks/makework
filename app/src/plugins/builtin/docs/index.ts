import { solidView } from "../../solid";
import type { ClientPlugin } from "../../types";
import { docsSkills, docsIndex } from "./agentSkills";
import { docsDisk } from "./disk";
import DocsView from "./DocsView";
import { listPages } from "./data";
import { docsOverview } from "./overview";
import { appVersion } from "../../../core/version";

export const docsPlugin: ClientPlugin = {
  manifest: {
    id: "makework.docs",
    icon: "channel-docs",
    name: "Docs",
    version: appVersion,
    description: "Markdown pages in a tree, with preview, edit and side by side modes, and export as .md files.",
    author: "MakeWork",
    contributes: {
      channelTypes: [
        { id: "docs", label: "Docs", description: "A tree of pages to write together", icon: "channel-docs", loader: "pages" },
      ],
    },
  },
  agentSkills: { docs: [...docsSkills] },
  agentIndex: { docs: docsIndex },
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
