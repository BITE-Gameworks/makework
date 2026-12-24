import { solidView } from "../../solid";
import type { ClientPlugin } from "../../types";
import Dashboard, { metricsCard } from "./Dashboard";
import { dashboardCore } from "./plugin";

const plugin: ClientPlugin = {
  ...dashboardCore,
  homeCard: { dashboard: { label: "Metrics", icon: "metrics", wide: true, render: metricsCard } },
  channelViews: { dashboard: solidView(Dashboard) },
};

export default plugin;
