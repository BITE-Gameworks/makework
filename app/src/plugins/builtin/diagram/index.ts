import { lazyView } from "../../solid";
import type { ClientPlugin } from "../../types";
import { diagramSkills, diagramIndex } from "./agentSkills";
import { diagramCore } from "./plugin";

export const diagramPlugin: ClientPlugin = {
  ...diagramCore,
  channelViews: { diagram: lazyView(() => import("./DiagramView")) },
  agentSkills: { diagram: [...diagramSkills] },
  agentIndex: { diagram: diagramIndex },
};

// The plugin's .mwp, which the workspace shares with members whose app has an older diagram (decision 0058).
export async function diagramPackage(): Promise<Uint8Array> {
  const { default: url } = await import("virtual:mwp/diagram");
  return new Uint8Array(await (await fetch(url)).arrayBuffer());
}
