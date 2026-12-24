// Work that looks at a clip frame by frame: following what a mask covers, and steadying a shaky camera.
import { makeCanvas } from "../canvas/makeCanvas";
import { withKeyAt, type Key } from "../media/keyframes";
import { createTracker, grayOf, motionBetween, steadied, type GrayFrame, type Motion } from "../media/video/motion";
import { FrameReader } from "../media/video/reader";
import type { Footage } from "./compositor";
import { localTime, lookAt, sourceTime, timeOfLocal, type Clip, type Region, type Steady } from "./model";

const side = 320;
// A key this often follows a movement closely enough.
const keysPerSecond = 10;
const lost = 0.5;

interface Work { signal: AbortSignal; onProgress(share: number): void }

// Gray frames of a clip at the given times, one after another.
async function* grays(footage: Footage, clip: Clip, times: number[], { signal, onProgress }: Work): AsyncGenerator<GrayFrame> {
  const video = await footage.video(clip);
  const reader = new FrameReader(video);
  const scale = Math.min(1, side / Math.max(video.width, video.height));
  const canvas = makeCanvas(Math.max(1, Math.round(video.width * scale)), Math.max(1, Math.round(video.height * scale)));
  const c = canvas.getContext("2d", { willReadFrequently: true })!;
  try {
    for (const [i, time] of times.entries()) {
      signal.throwIfAborted();
      (await reader.at(time)).draw(c, 0, 0, canvas.width, canvas.height);
      yield grayOf(c.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height);
      onProgress((i + 1) / times.length);
      if (i % 4 === 0) await new Promise((done) => setTimeout(done));
    }
  } finally {
    reader.close();
  }
}

// Keys that keep the mask on what it covers at `from`, up to the region's end or until it is lost (`until`).
export async function trackMask(footage: Footage, r: Region, clip: Clip, from: number, fps: number, work: Work): Promise<{ x: Key[]; y: Key[]; until: number; found: boolean }> {
  const start = localTime(r, Math.max(r.start, Math.min(from, r.start + r.length)));
  const end = localTime(r, r.start + r.length);
  const mask = lookAt(r.look, start).mask!;
  const count = Math.max(1, Math.floor((end - start) * fps));
  const locals = Array.from({ length: count }, (_, i) => start + i / fps);
  const keyEvery = Math.max(1, Math.round(fps / keysPerSecond));
  let [x, y]: [Key[], Key[]] = [[], []];
  let tracker: ReturnType<typeof createTracker> | undefined;
  let i = 0;
  for await (const frame of grays(footage, clip, locals.map((u) => sourceTime(r, u, clip.duration)), work)) {
    const u = locals[i]!;
    const center = { x: mask.x * frame.width, y: mask.y * frame.height };
    let at = { ...center, score: 1 };
    if (tracker) at = tracker.next(frame);
    else tracker = createTracker(frame, center, { w: Math.max(12, mask.w * frame.width), h: Math.max(12, mask.h * frame.height) });
    if (at.score < lost) return { x, y, until: timeOfLocal(r, u), found: false };
    if (i % keyEvery === 0 || i === count - 1) {
      x = withKeyAt(x, u, at.x / frame.width, "linear");
      y = withKeyAt(y, u, at.y / frame.height, "linear");
    }
    i++;
  }
  return { x, y, until: r.start + r.length, found: true };
}

// Movement that cancels the camera's in the part of the clip a region shows. `smoothness` is in seconds.
export async function steadyRegion(footage: Footage, r: Region, clip: Clip, smoothness: number, work: Work): Promise<Steady> {
  const ends = [r.start, r.start + r.length].map((t) => sourceTime(r, localTime(r, t), clip.duration));
  const [from, to] = [Math.max(0, Math.min(...ends)), Math.min(clip.duration, Math.max(...ends))];
  const fps = clip.fps || 30;
  const count = Math.max(2, Math.ceil((to - from) * fps));
  const motions: Motion[] = [];
  let before: GrayFrame | null = null;
  for await (const frame of grays(footage, clip, Array.from({ length: count }, (_, i) => from + i / fps), work)) {
    if (before) motions.push(motionBetween(before, frame));
    before = frame;
  }
  const { width, height } = before!;
  const { corrections, zoom } = steadied(motions, smoothness * fps, { width, height });
  const round = (v: number) => Math.round(v * 10_000) / 10_000;
  return { from, fps, width, zoom: round(zoom), moves: corrections.flatMap((m) => [m.dx, m.dy, m.angle, m.scale].map(round)) };
}
