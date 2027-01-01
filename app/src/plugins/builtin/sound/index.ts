import { lazyView } from "../../solid";
import type { ClientPlugin } from "../../types";
import { soundAiSkills, soundIndex, soundSkills } from "./agentSkills";
import { freesoundSkills } from "./freesoundSkills";
import { soundCore } from "./plugin";
import { searchFreesound } from "./searchFreesound";

export const soundPlugin: ClientPlugin = {
  ...soundCore,
  agentSkills: { sound: [...soundSkills, ...freesoundSkills, ...soundAiSkills] },
  agentIndex: { sound: soundIndex },
  channelViews: { sound: lazyView(async () => {
    const { StyledSoundView } = await import("./package");
    return { default: ({ context }) => StyledSoundView({ context, search: searchFreesound }) };
  }) },
};

export async function soundPackage(): Promise<Uint8Array> {
  const { default: url } = await import("virtual:mwp/sound");
  return new Uint8Array(await (await fetch(url)).arrayBuffer());
}
