import { lazyView } from "../../solid";
import type { ClientPlugin } from "../../types";
import { paintAiSkills, paintIndex, paintPhotoSkills, paintSkills } from "./agentSkills";
import { paintCore } from "./plugin";

export const paintPlugin: ClientPlugin = {
  ...paintCore,
  channelViews: { paint: lazyView(() => import("./PaintView")) },
  agentSkills: { paint: [...paintSkills, ...paintAiSkills, ...paintPhotoSkills] },
  agentIndex: { paint: paintIndex },
};

// The plugin's .mwp, which the workspace shares with members whose app doesn't have it built in.
export async function paintPackage(): Promise<Uint8Array> {
  const { default: url } = await import("virtual:mwp/paint");
  return new Uint8Array(await (await fetch(url)).arrayBuffer());
}
