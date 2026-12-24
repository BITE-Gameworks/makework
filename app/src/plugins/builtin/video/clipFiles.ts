// What is in the files clips are made of: their size and length, their sound, and small copies to edit with.
import type { ChannelContext } from "../../types";
import { readPicture } from "../canvas/loadImage";
import { makeCanvas } from "../canvas/makeCanvas";
import { decode } from "../media/audioEngine";
import { contentUrl } from "../media/content";
import { openVideo, type Video } from "../media/video/read";
import { exportVideo } from "../media/video/write";
import { kindOfFile, type Clip } from "./model";

type Reads = Pick<ChannelContext, "files" | "convert">;
export type Described = Pick<Clip, "kind" | "width" | "height" | "duration" | "fps" | "hasSound">;

const copySide = 640;
const copyFps = 30;
// Smaller ones are light enough as they are.
const lightBytes = 20 * 1024 ** 2;

export const needsLightCopy = (clip: Pick<Clip, "kind" | "size" | "previewUrl">) => clip.kind === "video" && clip.size > lightBytes && !clip.previewUrl;

async function withVideo<T>(source: Blob | string, convert: Reads["convert"], work: (video: Video) => Promise<T>): Promise<T> {
  const made: string[] = [];
  const address = () => {
    if (typeof source === "string") return source;
    made.push(URL.createObjectURL(source));
    return made[0]!;
  };
  try {
    const video = await openVideo(source, convert && (() => convert.video(address(), () => {})));
    return await work(video).finally(() => video.close());
  } finally {
    made.forEach((url) => URL.revokeObjectURL(url));
  }
}

const describeSound = async (file: Blob): Promise<Described> => ({ kind: "audio", width: 0, height: 0, fps: 0, hasSound: true, duration: (await decode(file)).duration });

export async function describeFile(file: File, convert: Reads["convert"]): Promise<Described> {
  const kind = kindOfFile({ name: file.name, mime: file.type });
  if (!kind) throw new Error(`${file.name} isn't a video, picture or sound.`);
  if (kind === "audio") return describeSound(file);
  if (kind === "image") {
    const { width, height } = await readPicture(file);
    return { kind, width, height, fps: 0, hasSound: false, duration: 0 };
  }
  try {
    return await withVideo(file, convert, async ({ width, height, fps, hasSound, duration }) => ({ kind, width, height, fps, hasSound, duration }));
  } catch (e) {
    // Recordings of sound alone are often named as videos.
    return describeSound(file).catch(() => { throw e; });
  }
}

export async function fetchClip(ctx: Reads, clip: { url: string; name: string; mime: string }, signal?: AbortSignal): Promise<File> {
  return new File([await (await fetch(await contentUrl(ctx.files!, clip.url, signal), { signal })).blob()], clip.name, { type: clip.mime });
}

// A clip's sound out of its file, or out of `url`, its small copy.
export async function readClipSound(ctx: Reads, clip: Clip, url = clip.url, signal?: AbortSignal): Promise<AudioBuffer> {
  if (clip.kind === "audio") return decode(await fetchClip(ctx, { ...clip, url }, signal));
  return withVideo(await contentUrl(ctx.files!, url, signal), ctx.convert, async (video) => {
    const sound = await video.sound();
    if (!sound) throw new Error(`${clip.name} has no sound.`);
    return sound;
  });
}

// A small copy of a video, with its sound.
export function lightCopy(ctx: Reads, file: Blob, signal: AbortSignal, onProgress: (share: number) => void): Promise<Blob> {
  return withVideo(file, ctx.convert, async (video) => {
    const scale = Math.min(1, copySide / Math.max(video.width, video.height));
    const even = (side: number) => Math.max(2, Math.round((side * scale) / 2) * 2);
    const canvas = makeCanvas(even(video.width), even(video.height));
    const fps = Math.min(copyFps, video.fps || copyFps);
    const count = Math.max(1, Math.round(video.duration * fps));
    const frames = video.frames(Array.from({ length: count }, (_, i) => i / fps));
    const options = { fps, count, sound: await video.sound(), aac: ctx.convert?.aac, signal, onProgress };
    return exportVideo("mp4", canvas, options, async () => {
      const { value } = await frames.next();
      if (!value) return;
      value.draw(canvas.getContext("2d")!, 0, 0, canvas.width, canvas.height);
      value.close();
    }).finally(() => frames.return());
  });
}
