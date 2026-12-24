// What the built-in plugin and its workspace package (package.ts) share: links, files and credits.
import type { ClientPlugin, PluginManifest } from "../../types";
import { timelineLinks } from "../media/timelineLinks";
import manifest from "./manifest.json";
import { tables } from "./model";
import { videoCredits, videoSource } from "./source";

export const videoCore: ClientPlugin = {
  manifest: {
    ...(manifest as PluginManifest),
    icon: "channel-video",
    contributes: { channelTypes: [
      { id: "video", label: "Video", icon: "channel-video", description: manifest.description, loader: "list" },
    ] },
  },
  sources: { video: videoSource },
  credits: { video: videoCredits },
  links: { video: timelineLinks(tables.timelines) },
};
