import { lazyMount, lazyView } from "../../solid";
import type { ClientPlugin } from "../../types";
import { dashboardCore } from "./plugin";

export const dashboardPlugin: ClientPlugin = {
  ...dashboardCore,
  homeCard: { dashboard: {
    label: "Metrics", icon: "metrics", wide: true,
    render: (context) => lazyMount(async () => (await import("./Dashboard")).metricsCard(context)),
  } },
  channelViews: { dashboard: lazyView(() => import("./Dashboard")) },
};

export async function dashboardPackage(): Promise<Uint8Array> {
  const { default: url } = await import("virtual:mwp/dashboard");
  return new Uint8Array(await (await fetch(url)).arrayBuffer());
}
