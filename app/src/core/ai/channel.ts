// The ChannelAi a channel's view gets (plugins/types.ts): core/ai for one workspace, loaded on first use.
import type { ChannelAi } from "../../plugins/types";
import { aiOn } from "./settings";
import { segmenter } from "./segment";

export function channelAi(workspaceId: string): ChannelAi {
  return {
    on: aiOn,
    json: async (target, messages, schema, options) =>
      (await (await import(".")).aiJson<never>({ ...target, workspaceId }, messages, schema, options)).value,
    imageModels: async () => (await import(".")).aiImageModels(workspaceId),
    image: async (target, request, signal) => (await import(".")).aiImage({ ...target, workspaceId }, request, signal),
    upscale: async (request, signal) => (await import(".")).aiUpscale({ workspaceId }, request, signal),
    segmenter: () => segmenter(workspaceId),
    setPicture: async (model, picture) => (await import(".")).aiSetImagePicture(workspaceId, model, picture),
  };
}
