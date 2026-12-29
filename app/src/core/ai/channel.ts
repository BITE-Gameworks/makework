// The ChannelAi a channel's view gets (plugins/types.ts): core/ai for one workspace, loaded on first use.
import type { ChannelAi } from "../../plugins/types";
import { aiOn } from "./settings";
import { segmenter } from "./segment";
import { speechLanguages } from "../speech";
import { downloadSpeech, localSpeech, speechPlan, transcribe } from "./speech";
import { cutoutMask, cutoutPlan, downloadCutout, localCutout } from "./cutout";

export function channelAi(workspaceId: string): ChannelAi {
  return {
    on: aiOn,
    json: async (target, messages, schema, options) =>
      (await (await import(".")).aiJson<never>({ ...target, workspaceId }, messages, schema, options)).value,
    chatModels: async (role) => (await import(".")).aiChatModels(role, workspaceId),
    roleSetup: async (role) => {
      const { canSetUpRole, setupModelOf } = await import("./roleSetup");
      const model = setupModelOf(role);
      return { set: await (await import(".")).aiRoleSet(role, workspaceId), offer: model && canSetUpRole(role) ? { label: model.label, bytes: model.bytes } : null };
    },
    setUpRole: async (role, onProgress, signal) => (await import("./roleSetup")).setUpRole(role, onProgress, signal),
    imageModels: async () => (await import(".")).aiImageModels(workspaceId),
    image: async (target, request, signal, onProgress) => (await import(".")).aiImage({ ...target, workspaceId }, request, signal, onProgress),
    upscale: async (request, signal, onProgress) => (await import(".")).aiUpscale({ workspaceId }, request, signal, onProgress),
    layers: async (request, signal, onProgress) => (await import(".")).aiLayers({ workspaceId }, request, signal, onProgress),
    video: {
      models: async () => (await import(".")).aiVideoModels(workspaceId),
      make: async (request, signal, onProgress) => (await import(".")).aiVideo({ workspaceId }, request, signal, onProgress),
    },
    audio: {
      models: async () => (await import(".")).aiAudioModels(workspaceId),
      make: async (request, signal, onProgress) => (await import(".")).aiAudio({ workspaceId }, request, signal, onProgress),
      voices: async () => (await import(".")).aiAudioVoices(workspaceId),
      addVoice: async (model, voice) => (await import(".")).aiAddAudioVoice(workspaceId, model, voice),
      removeVoice: async (id) => (await import(".")).aiRemoveAudioVoice(workspaceId, id),
    },
    seesPictures: async (target) => (await import(".")).aiSeesPictures({ ...target, workspaceId }),
    segmenter: () => segmenter(workspaceId),
    cutout: { downloaded: () => !!localCutout(), plan: cutoutPlan, download: downloadCutout, mask: cutoutMask },
    speech: { languages: speechLanguages, downloaded: () => !!localSpeech(), plan: speechPlan, download: downloadSpeech, transcribe },
    setPicture: async (model, picture) => (await import(".")).aiSetImagePicture(workspaceId, model, picture),
  };
}
