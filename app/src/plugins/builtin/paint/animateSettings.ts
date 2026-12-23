// A picture's animation settings, kept on this device: the Animate tab changes them, and the editor draws its onion skin
// from them.
import { createStore } from "solid-js/store";
import { readJson, writeJson } from "../../../core/storage";
import type { FrameSettings } from "./frames";

export const videoFormats = [
  { value: "mp4", label: "Video (MP4)" }, { value: "webm", label: "Video (WebM)" }, { value: "awebp", label: "Animated WebP" }, { value: "gif", label: "GIF" },
  { value: "apng", label: "Animated PNG" }, { value: "sheet", label: "Sprite sheet (PNG)" }, { value: "frames", label: "PNG per frame (zip)" },
] as const;
export const isVideo = (format: VideoFormat): format is "mp4" | "webm" => format === "mp4" || format === "webm";
export type VideoFormat = (typeof videoFormats)[number]["value"];

export interface AnimateSettings extends FrameSettings {
  format: VideoFormat;
  // Times larger than the picture.
  size: number;
  // Times a video plays it through.
  times: number;
  // The picture's background color behind the frames; videos always have one.
  background: boolean;
  // 0: as square as it can be.
  columns: number;
}

const defaults: AnimateSettings = {
  fps: 12, order: "up", pingPong: false, hidden: false, held: [], left: [],
  onion: false, onionBefore: 1, onionAfter: 1, onionOpacity: 0.35,
  format: "webm", size: 1, loop: true, times: 1, background: true, columns: 0,
};

export type AnimateStore = ReturnType<typeof createAnimateSettings>;

export function createAnimateSettings(workspaceId: string, fileId: number) {
  const key = `paint.video.${workspaceId}:${fileId}`;
  const [settings, setSettings] = createStore<AnimateSettings>({ ...defaults, ...readJson<Partial<AnimateSettings>>(key, {}) });
  return {
    settings,
    set(changes: Partial<AnimateSettings>) {
      setSettings(changes);
      writeJson(key, { ...settings });
    },
  };
}
