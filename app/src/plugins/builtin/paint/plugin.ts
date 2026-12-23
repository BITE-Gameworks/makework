// What the built-in plugin and its workspace package (package.ts) share: the view, links, exports and folder layout.
import { solidView } from "../../solid";
import type { ClientPlugin, PluginManifest } from "../../types";
import { listFiles } from "./data";
import { paintDisk } from "./disk";
import { paintExports } from "./exports";
import packageManifest from "./manifest.json";
import { toFile } from "./model";
import { effects } from "./effects";
import { accelerated } from "./gpuEffects";
import { anisotropicKuwahara } from "./kuwahara";
import { parallelKuwahara } from "./parallelKuwahara";
import PaintView from "./PaintView";

export const paintCore: ClientPlugin = {
  imageEffects: effects.map((effect) => effect === anisotropicKuwahara ? { ...effect, previewSteps: parallelKuwahara } : accelerated(effect)),
  manifest: {
    ...(packageManifest as Pick<PluginManifest, "id" | "name" | "version" | "description" | "author" | "minApp" | "data">),
    icon: "channel-paint",
    contributes: {
      channelTypes: [
        { id: "paint", label: "Image", description: "Paint, edit photos and generate pictures, with layers and effects", icon: "channel-paint", loader: "canvas" },
      ],
    },
  },
  channelViews: { paint: solidView(PaintView) },
  disk: { paint: paintDisk },
  exports: { paint: paintExports },
  links: { paint: {
    async resolve(target, context) {
      if (target.kind !== "picture") return null;
      const file = (await listFiles(context.api, context.channel.id)).map(toFile).find((f) => f.id === Number(target.id));
      return file ? { title: file.name, icon: file.kind === "folder" ? "code-folder" : "channel-paint" } : null;
    },
    async search(query, context) {
      return (await listFiles(context.api, context.channel.id)).map(toFile)
        .filter((f) => f.kind === "file" && f.name.toLowerCase().includes(query.toLowerCase())).slice(0, 5)
        .map((f) => ({ kind: "picture", id: f.id, title: f.name, icon: "channel-paint" }));
    },
  } },
};
