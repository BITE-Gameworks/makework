// What the built-in plugin and its workspace package (package.ts) share: links, files and credits.
import type { ClientPlugin, PluginManifest } from "../../types";
import { timelineLinks } from "../media/timelineLinks";
import { soundDisk } from "./disk";
import manifest from "./manifest.json";
import { tables } from "./model";
import { soundCredits, soundSource } from "./source";

export const soundCore: ClientPlugin = {
  manifest: {
    ...(manifest as PluginManifest),
    icon: "channel-sound",
    contributes: { channelTypes: [
      { id: "sound", label: "Audio", icon: "channel-sound", description: manifest.description, loader: "list" },
    ] },
  },
  disk: { sound: soundDisk },
  sources: { sound: soundSource },
  credits: { sound: soundCredits },
  links: { sound: timelineLinks(tables.timelines) },
};
