// A timeline as a video file, made of the original files.
import type { ChannelContext, ImageEffect } from "../../types";
import { makeCanvas } from "../canvas/makeCanvas";
import { render } from "../media/audioEngine";
import { exportVideo, type VideoContainer } from "../media/video/write";
import { readClipSound } from "./clipFiles";
import { Compositor, Footage, type Project } from "./compositor";
import { fullMix, soundClips } from "./mix";

const soundRate = 48000;

export interface VideoWork {
  ctx: Pick<ChannelContext, "files" | "convert">;
  project: Project;
  effects(): ImageEffect[];
  timelineId: number;
  from: number;
  to: number;
  signal: AbortSignal;
}

export async function renderSound({ ctx, project, timelineId, from, to, signal }: Omit<VideoWork, "effects">, rate = soundRate): Promise<AudioBuffer | null> {
  if (!soundClips(project, timelineId).length) return null;
  const mix = await fullMix(project, timelineId, (id) => readClipSound(ctx, project.clip(id)!, undefined, signal), signal);
  return mix.regions.length ? render(mix, from, to, { rate, tail: false }) : null;
}

export async function renderVideo(work: VideoWork, options: { container: VideoContainer; width: number; height: number; fps: number; file?: FileSystemWritableFileStream; onProgress(share: number): void }): Promise<Blob | null> {
  const { ctx, project, effects, timelineId, from, to, signal } = work;
  const { container, width, height, fps, file, onProgress } = options;
  const canvas = makeCanvas(width, height);
  const footage = new Footage(ctx, true, signal);
  const compositor = new Compositor(project, footage, effects);
  try {
    return await exportVideo(container, canvas, { fps, count: Math.max(1, Math.round((to - from) * fps)), sound: await renderSound(work), aac: ctx.convert?.aac, file, signal, onProgress },
      (i) => compositor.draw(canvas, timelineId, from + i / fps));
  } finally {
    compositor.close();
    footage.close();
  }
}

// One frame of a timeline at its full size.
export async function renderFrame({ ctx, project, effects, timelineId, from, signal }: Omit<VideoWork, "to">): Promise<HTMLCanvasElement> {
  const { width, height } = project.timeline(timelineId)!;
  const canvas = makeCanvas(width, height);
  const footage = new Footage(ctx, true, signal);
  const compositor = new Compositor(project, footage, effects);
  try {
    await compositor.draw(canvas, timelineId, from);
    return canvas;
  } finally {
    compositor.close();
    footage.close();
  }
}
