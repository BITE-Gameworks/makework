// What the built-in plugin and its workspace package (package.ts) share.
import type { ClientPlugin, PluginManifest } from "../../types";
import manifest from "./manifest.json";

export const dashboardCore: ClientPlugin = {
  manifest: {
    ...(manifest as PluginManifest),
    icon: "metrics",
    contributes: { channelTypes: [
      { id: "dashboard", label: "Dashboard", icon: "metrics", description: manifest.description, loader: "list" },
    ] },
  },
};
