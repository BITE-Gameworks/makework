// What the built-in plugin and its workspace package (package.ts) share: the view, links, overview and folder layout.
import { solidView } from "../../solid";
import type { ClientPlugin, PluginManifest } from "../../types";
import { loadCatalog, readWith } from "./data";
import { objectsDisk } from "./disk";
import { objectsExports } from "./exports";
import packageManifest from "./manifest.json";
import { objectMatcher } from "./model";
import ObjectsView from "./ObjectsView";
import { objectsOverview } from "./overview";

export const objectsCore: ClientPlugin = {
  manifest: {
    ...(packageManifest as Pick<PluginManifest, "id" | "name" | "version" | "description" | "author" | "minApp" | "data">),
    icon: "channel-objects",
    contributes: {
      channelTypes: [{
        id: "objects", label: "Objects", description: "Typed objects with fields and links, exported as JSON5 or JSON",
        icon: "channel-objects", loader: "list",
      }],
    },
  },
  channelViews: { objects: solidView(ObjectsView) },
  overview: { objects: objectsOverview },
  disk: { objects: objectsDisk },
  exports: { objects: objectsExports },
  links: {
    objects: {
      async resolve(target, context) {
        if (target.kind !== "object") return null;
        const catalog = await loadCatalog(readWith(context.api), context.channel.id);
        const object = catalog.objects.find((o) => o.id === Number(target.id));
        const type = catalog.types.find((t) => t.id === object?.typeId);
        return object ? { title: object.name, detail: type?.name, icon: "channel-objects" } : null;
      },
      async search(query, context) {
        const catalog = await loadCatalog(readWith(context.api), context.channel.id);
        const types = new Map(catalog.types.map((t) => [t.id, t.name]));
        return catalog.objects.filter(objectMatcher(catalog, query)).slice(0, 5).map((o) => ({
          kind: "object", id: o.id, title: o.name, detail: types.get(o.typeId), icon: "channel-objects",
        }));
      },
    },
  },
};
