import { account, accountKey } from "../../../core/account";
import { searchSounds } from "../../../core/userServer";
import { lazyView } from "../../solid";
import type { ClientPlugin } from "../../types";
import { soundAiSkills, soundIndex, soundSkills } from "./agentSkills";
import { soundCore } from "./plugin";

function search(query: string, page: number) {
  const current = account();
  if (!current) throw new Error("Sign in to MakeWork to search Freesound.");
  return searchSounds({ id: current.id, key: accountKey() }, query, page);
}

export const soundPlugin: ClientPlugin = {
  ...soundCore,
  agentSkills: { sound: [...soundSkills, ...soundAiSkills] },
  agentIndex: { sound: soundIndex },
  channelViews: { sound: lazyView(async () => {
    const { StyledSoundView } = await import("./package");
    return { default: ({ context }) => StyledSoundView({ context, search }) };
  }) },
};

export async function soundPackage(): Promise<Uint8Array> {
  const { default: url } = await import("virtual:mwp/sound");
  return new Uint8Array(await (await fetch(url)).arrayBuffer());
}
