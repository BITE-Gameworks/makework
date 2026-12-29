import { lazyView } from "../../solid";
import type { ClientPlugin } from "../../types";
import { docsIndex, docsSiteSkills, docsSkills } from "./agentSkills";
import { docsCore } from "./plugin";

export const docsPlugin: ClientPlugin = {
  ...docsCore,
  channelViews: { docs: lazyView(() => import("./DocsView")) },
  agentSkills: { docs: [...docsSkills, ...docsSiteSkills] },
  agentIndex: { docs: docsIndex },
};

// The plugin's .mwp, which the workspace shares with members whose app has an older docs (decision 0058).
export async function docsPackage(): Promise<Uint8Array> {
  const { default: url } = await import("virtual:mwp/docs");
  return new Uint8Array(await (await fetch(url)).arrayBuffer());
}
