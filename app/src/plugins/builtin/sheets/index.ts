import { lazyView } from "../../solid";
import type { ClientPlugin } from "../../types";
import { sheetsSkills, sheetsIndex } from "./agentSkills";
import { sheetsCore } from "./plugin";

export const sheetsPlugin: ClientPlugin = {
  ...sheetsCore,
  channelViews: { sheets: lazyView(() => import("./SheetsView")) },
  agentSkills: { sheets: [...sheetsSkills] },
  agentIndex: { sheets: sheetsIndex },
};

// The plugin's .mwp, which the workspace shares with members whose app has an older sheets (decision 0058).
export async function sheetsPackage(): Promise<Uint8Array> {
  const { default: url } = await import("virtual:mwp/sheets");
  return new Uint8Array(await (await fetch(url)).arrayBuffer());
}
