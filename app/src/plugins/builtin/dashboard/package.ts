import { solidView } from "../../solid";
import type { ClientPlugin, PluginManifest } from "../../types";
import Dashboard, { metricsCard } from "./Dashboard";
import manifest from "./manifest.json";

const plugin: ClientPlugin = {
  manifest: {
    ...(manifest as PluginManifest),
    icon: "metrics",
    contributes: { channelTypes: [
      { id: "dashboard", label: "Dashboard", icon: "metrics", description: manifest.description, loader: "list" },
    ] },
  },
  homeCard: { dashboard: { label: "Metrics", icon: "metrics", wide: true, render: metricsCard } },
  channelViews: { dashboard: solidView(Dashboard) },
};

export default plugin;
