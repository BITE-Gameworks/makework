import { lazyView } from "../../solid";
import type { ClientPlugin } from "../../types";
import { videoAiSkills, videoIndex, videoSkills } from "./agentSkills";
import { videoCore } from "./plugin";

export const videoPlugin: ClientPlugin = {
  ...videoCore,
  agentSkills: { video: [...videoSkills, ...videoAiSkills] },
  agentIndex: { video: videoIndex },
  channelViews: { video: lazyView(async () => ({ default: (await import("./package")).StyledVideoView })) },
};

export async function videoPackage(): Promise<Uint8Array> {
  const { default: url } = await import("virtual:mwp/video");
  return new Uint8Array(await (await fetch(url)).arrayBuffer());
}
