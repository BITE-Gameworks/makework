// Keeps a picture or video for a post. For a video it reads how long and large it is, and a frame to show for it.
import type { ChannelFiles, MadeFrom } from "../../types";
import { mediaOf, type DraftMedia } from "./data";

const thumbSide = 320;
const readMs = 15_000;

interface Facts { seconds: number; width: number; height: number; thumb: string }

async function factsOf(file: File): Promise<Facts | null> {
  if (typeof document === "undefined") return null;
  const video = document.createElement("video");
  const url = URL.createObjectURL(file);
  const heard = (event: string) => new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("The video took too long to read.")), readMs);
    video.addEventListener(event, () => { clearTimeout(timer); resolve(); }, { once: true });
    video.addEventListener("error", () => { clearTimeout(timer); reject(new Error("The video can't be read here.")); }, { once: true });
  });
  try {
    video.muted = true;
    video.preload = "auto";
    const loaded = heard("loadeddata");
    video.src = url;
    await loaded;
    const seconds = Number.isFinite(video.duration) ? video.duration : 0;
    // Videos often start black.
    const sought = heard("seeked");
    video.currentTime = Math.min(1, seconds / 3);
    await sought;
    const { videoWidth: width, videoHeight: height } = video;
    const scale = Math.min(1, thumbSide / Math.max(width, height));
    const canvas = Object.assign(document.createElement("canvas"), { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) });
    canvas.getContext("2d")!.drawImage(video, 0, 0, canvas.width, canvas.height);
    return { seconds, width, height, thumb: canvas.toDataURL("image/jpeg", 0.7) };
  } catch {
    // A format this device can't play still posts.
    return null;
  } finally {
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  }
}

// Null when the user cancelled.
export async function keepMedia(files: ChannelFiles, file: File, source: MadeFrom | null = null): Promise<DraftMedia | null> {
  const facts = file.type.startsWith("video/") ? await factsOf(file) : null;
  return files.upload(file, async (stored) => ({ ...mediaOf(stored), ...facts, source }));
}
