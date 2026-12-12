// The ChannelAi a channel's view gets (plugins/types.ts): core/ai for one workspace, loaded on first use.
import type { ChannelAi } from "../../plugins/types";
import { aiOn } from "./settings";
import { segmenter } from "./segment";
import { cutoutMask, cutoutPlan, downloadCutout, localCutout } from "./cutout";

export function channelAi(workspaceId: string): ChannelAi {
  return {
    on: aiOn,
    json: async (target, messages, schema, options) =>
      (await (await import(".")).aiJson<never>({ ...target, workspaceId }, messages, schema, options)).value,
    chatModels: async (role) => (await import(".")).aiChatModels(role, workspaceId),
    imageModels: async () => (await import(".")).aiImageModels(workspaceId),
    image: async (target, request, signal, onProgress) => (await import(".")).aiImage({ ...target, workspaceId }, request, signal, onProgress),
    upscale: async (request, signal, onProgress) => (await import(".")).aiUpscale({ workspaceId }, request, signal, onProgress),
    segmenter: () => segmenter(workspaceId),
    cutout: { downloaded: () => !!localCutout(), plan: cutoutPlan, download: downloadCutout, mask: cutoutMask },
    setPicture: async (model, picture) => (await import(".")).aiSetImagePicture(workspaceId, model, picture),
  };
}
