import { account, accountKey } from "../../../core/account";
import { searchSounds } from "../../../core/userServer";
import { addStyle } from "../../packageKit";
import { solidView } from "../../solid";
import { soundAiSkills, soundIndex, soundSkills } from "./agentSkills";
import plugin, { soundStyle } from "./package";
import SoundView from "./SoundView";

export const soundPlugin = {
  ...plugin,
  agentSkills: { sound: [...soundSkills, ...soundAiSkills] },
  agentIndex: { sound: soundIndex },
  channelViews: { sound: solidView(({ context }) => {
    addStyle("makework-sound-style", soundStyle);
    return SoundView({ context, search(query, page) {
      const current = account();
      if (!current) throw new Error("Sign in to MakeWork to search Freesound.");
      return searchSounds({ id: current.id, key: accountKey() }, query, page);
    } });
  }) },
};

export async function soundPackage(): Promise<Uint8Array> {
  const { default: url } = await import("virtual:mwp/sound");
  return new Uint8Array(await (await fetch(url)).arrayBuffer());
}
