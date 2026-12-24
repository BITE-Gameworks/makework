import { lazyView } from "../../solid";
import type { ClientPlugin } from "../../types";
import { designRigSkills } from "./rigSkills";
import { designSkills, designBoardSkills, designChangeSkills, designComponentSkills, designDrawSkills, designGroupSkills, designPictureSkills, designSceneSkills, designIndex } from "./agentSkills";
import { designCore } from "./plugin";

export const designPlugin: ClientPlugin = {
  ...designCore,
  channelViews: { design: lazyView(() => import("./DesignView")) },
  agentSkills: { design: [...designSkills, ...designChangeSkills, ...designDrawSkills, ...designGroupSkills, ...designSceneSkills, ...designComponentSkills, ...designBoardSkills, ...designPictureSkills, ...designRigSkills] },
  agentIndex: { design: designIndex },
};

// The plugin's .mwp, which the workspace shares with members whose app has an older design (decision 0058).
export async function designPackage(): Promise<Uint8Array> {
  const { default: url } = await import("virtual:mwp/design");
  return new Uint8Array(await (await fetch(url)).arrayBuffer());
}
