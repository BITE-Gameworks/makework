import { lazyView } from "../../solid";
import type { ClientPlugin } from "../../types";
import { objectsIndex, objectsSkills } from "./agentSkills";
import { objectsCore } from "./plugin";

export const objectsPlugin: ClientPlugin = {
  ...objectsCore,
  channelViews: { objects: lazyView(() => import("./ObjectsView")) },
  agentSkills: { objects: [...objectsSkills] },
  agentIndex: { objects: objectsIndex },
};

// The plugin's .mwp, which the workspace shares with members whose app doesn't have it built in.
export async function objectsPackage(): Promise<Uint8Array> {
  const { default: url } = await import("virtual:mwp/objects");
  return new Uint8Array(await (await fetch(url)).arrayBuffer());
}
