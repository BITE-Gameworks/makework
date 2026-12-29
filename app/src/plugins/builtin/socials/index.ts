import { lazyView } from "../../solid";
import type { ClientPlugin } from "../../types";
import { socialsSkills } from "./agentSkills";
import { socialsCore } from "./plugin";

export const socialsPlugin: ClientPlugin = {
  ...socialsCore,
  channelViews: { socials: lazyView(() => import("./SocialsView")) },
  agentSkills: { socials: [...socialsSkills] },
};

// The plugin's .mwp, which the workspace shares with members whose app doesn't have it built in.
export async function socialsPackage(): Promise<Uint8Array> {
  const { default: url } = await import("virtual:mwp/socials");
  return new Uint8Array(await (await fetch(url)).arrayBuffer());
}
