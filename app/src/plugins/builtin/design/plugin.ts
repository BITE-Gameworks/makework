// What the built-in plugin and its workspace package (package.ts) share: the view, links, overview, exports and folder
// layout.
import { solidView } from "../../solid";
import type { ClientPlugin, PluginManifest } from "../../types";
import { listNodes } from "./data";
import { designDisk } from "./disk";
import DesignView from "./DesignView";
import { designExports } from "./exportProvider";
import packageManifest from "./manifest.json";
import { kindIcons } from "./model";
import { designCredits } from "./credits";
import { designSource } from "./source";
import { designOverview } from "./overview";

export const designCore: ClientPlugin = {
  manifest: {
    ...(packageManifest as Pick<PluginManifest, "id" | "name" | "version" | "description" | "author" | "minApp" | "data">),
    icon: "channel-design",
    contributes: {
      channelTypes: [
        { id: "design", label: "Design", description: "A canvas for layouts, components and prototypes", icon: "channel-design", loader: "canvas" },
      ],
    },
  },
  channelViews: { design: solidView(DesignView) },
  overview: { design: designOverview },
  disk: { design: designDisk },
  exports: { design: designExports },
  sources: { design: designSource },
  credits: { design: designCredits },
  links: {
    design: {
      async resolve(target, ctx) {
        if (target.kind !== "node") return null;
        const node = (await listNodes(ctx.api, ctx.channel.id)).find((n) => n.id === Number(target.id));
        return node ? { title: node.name, icon: kindIcons[node.kind] } : null;
      },
      async search(query, ctx) {
        const nodes = await listNodes(ctx.api, ctx.channel.id);
        return nodes.filter((n) => n.name.toLowerCase().includes(query)).slice(0, 5)
          .map((n) => ({ kind: "node", id: n.id, title: n.name, icon: kindIcons[n.kind] }));
      },
    },
  },
};
