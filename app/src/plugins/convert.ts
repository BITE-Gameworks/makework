// Sound and video through ffmpeg (ChannelContext.convert), loaded when first used.
import type { ChannelContext } from "./types";

const never = () => new AbortController().signal;

export const convert: ChannelContext["convert"] = {
  aac: async (sound, signal = never()) => (await import("../core/videoConvert")).encodeAac(sound, signal),
  video: async (url, onProgress, signal = never()) => (await import("../core/videoConvert")).convertVideo(url, onProgress, signal),
};
