// The videos generated since the app opened, and the one being made: kept apart from the panel, so closing the channel
// or going to another one neither stops minutes of work nor loses its result.
import { createSignal } from "solid-js";
import type { ImageProgress } from "../../../core/imageGen";
import type { VideoGenRequest } from "../../../core/videoGen";
import type { ChannelAi } from "../../types";

export interface Take {
  id: string;
  blob: Blob;
  url: string;
  prompt: string;
  model: string;
  width: number;
  height: number;
  seconds: number;
  at: number;
  // The one it carries on, which it starts with, and that one's length.
  continues?: { id: string; seconds: number };
}

const mostTakes = 12;
const [takes, setTakes] = createSignal<Take[]>([]);
const [making, setMaking] = createSignal<{ stop: AbortController; progress: ImageProgress | null; since: number } | null>(null);
export { takes, making };

export function dropTake(take: Take): void {
  URL.revokeObjectURL(take.url);
  setTakes((list) => list.filter((t) => t !== take));
}

function loadVideo(url: string): Promise<HTMLVideoElement> {
  return new Promise((resolve, reject) => {
    const video = Object.assign(document.createElement("video"), { muted: true, preload: "auto", playsInline: true });
    video.onloadeddata = () => resolve(video);
    video.onerror = () => reject(new Error("The app can't read this video. Convert it to MP4 (H.264) first."));
    video.src = url;
  });
}

export async function takeOf(blob: Blob, about: Pick<Take, "prompt" | "model">): Promise<Take> {
  const url = URL.createObjectURL(blob);
  try {
    const video = await loadVideo(url);
    return { ...about, id: crypto.randomUUID(), blob, url, width: video.videoWidth, height: video.videoHeight, seconds: video.duration, at: Date.now() };
  } catch (e) {
    URL.revokeObjectURL(url);
    throw e;
  }
}

// An AI Node without ffmpeg gives an AVI, which no browser plays.
export async function playable(blob: Blob, signal: AbortSignal): Promise<Blob> {
  if (blob.type !== "video/x-msvideo") return blob;
  const { convertVideo } = await import("../../../core/videoConvert");
  const url = URL.createObjectURL(blob);
  try {
    return await (await fetch(await convertVideo(url, () => {}, signal))).blob();
  } finally {
    URL.revokeObjectURL(url);
  }
}

// One video at a time. Gives null when it was stopped.
export async function makeTake(ai: NonNullable<ChannelAi["video"]>, request: VideoGenRequest, continues?: Take["continues"]): Promise<Take | null> {
  if (making()) throw new Error("A video is being made already.");
  const stop = new AbortController();
  setMaking({ stop, progress: null, since: Date.now() });
  try {
    const made = await ai.make(request, stop.signal, (progress) => setMaking((m) => m && { ...m, progress }));
    const take = { ...(await takeOf(await playable(made, stop.signal), { prompt: request.prompt, model: request.model })), continues };
    setTakes((list) => {
      for (const old of list.slice(mostTakes - 1)) URL.revokeObjectURL(old.url);
      return [take, ...list].slice(0, mostTakes);
    });
    return take;
  } catch (e) {
    if (stop.signal.aborted) return null;
    throw e;
  } finally {
    setMaking(null);
  }
}
