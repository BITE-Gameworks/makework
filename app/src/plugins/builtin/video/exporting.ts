// A timeline as a video file, made of the original files.
import type { ChannelContext, ImageEffect } from "../../types";
import { makeCanvas } from "../canvas/makeCanvas";
import { render } from "../media/audioEngine";
import { exportVideo, type VideoContainer } from "../media/video/write";
import { readClipSound } from "./clipFiles";
import { Compositor, Footage, type Project } from "./compositor";
import { fullMix, soundClips } from "./mix";

const soundRate = 48000;

// A video in another shape than its timeline: "fill" cuts off what sticks out, "blur" shows all of it over a blurred copy.
export type Shape = "timeline" | "tall" | "square" | "wide";
export type Fit = "fill" | "blur";
const ratios = { tall: 9 / 16, square: 1, wide: 16 / 9 };
const even = (v: number) => Math.max(2, Math.round(v / 2) * 2);
// The size in a shape: its short side is the timeline's short side.
export function shapedSize({ width, height }: { width: number; height: number }, shape: Shape, scale = 1) {
  if (shape === "timeline") return { width: even(width * scale), height: even(height * scale) };
  const short = Math.min(width, height) * scale;
  const ratio = ratios[shape];
  return { width: even(ratio < 1 ? short : short * ratio), height: even(ratio < 1 ? short / ratio : short) };
}
// Where a picture goes in a frame, whole or covering all of it.
export function placed(from: { width: number; height: number }, to: { width: number; height: number }, cover: boolean) {
  const scale = (cover ? Math.max : Math.min)(to.width / from.width, to.height / from.height);
  const [w, h] = [from.width * scale, from.height * scale];
  return { x: (to.width - w) / 2, y: (to.height - h) / 2, w, h };
}
function reshape(from: HTMLCanvasElement, to: HTMLCanvasElement, fit: Fit) {
  const c = to.getContext("2d")!;
  const cover = placed(from, to, true);
  if (fit === "blur") c.filter = `blur(${Math.round(Math.min(to.width, to.height) / 27)}px)`;
  c.drawImage(from, cover.x, cover.y, cover.w, cover.h);
  c.filter = "none";
  if (fit === "fill") return;
  const whole = placed(from, to, false);
  c.drawImage(from, whole.x, whole.y, whole.w, whole.h);
}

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

export async function renderVideo(work: VideoWork, options: { container: VideoContainer; width: number; height: number; fps: number; fit?: Fit; file?: FileSystemWritableFileStream; onProgress(share: number): void }): Promise<Blob | null> {
  const { ctx, project, effects, timelineId, from, to, signal } = work;
  const { container, width, height, fps, fit, file, onProgress } = options;
  const timeline = project.timeline(timelineId)!;
  // Drawn as large as it shows, then put in the other shape.
  const spot = fit && placed(timeline, { width, height }, fit === "fill");
  const drawn = spot && makeCanvas(even(spot.w), even(spot.h));
  const canvas = makeCanvas(width, height);
  const footage = new Footage(ctx, true, signal);
  const compositor = new Compositor(project, footage, effects);
  try {
    return await exportVideo(container, canvas, { fps, count: Math.max(1, Math.round((to - from) * fps)), sound: await renderSound(work), aac: ctx.convert?.aac, file, signal, onProgress },
      async (i) => {
        await compositor.draw(drawn ?? canvas, timelineId, from + i / fps);
        if (drawn) reshape(drawn, canvas, fit!);
      });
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
