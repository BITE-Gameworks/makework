// What a video model takes and makes (docs/ai.md, Video models), as an AI Node tells the app. Another kind of video
// model needs only its own VideoSpec (ainode/imageFamilies.ts).
export type VideoInput = "first" | "last" | "references";

export interface VideoSpec {
  // Pictures it can start from, end at, or take people and things from. Every model makes a video from text alone.
  inputs: VideoInput[];
  // Carries on a finished video, whose last frames it sees.
  continues: boolean;
  sound: boolean;
  fps: number;
  // It makes `frameOffset` frames plus a multiple of `frameStep`.
  frameStep: number;
  frameOffset: number;
  // The usual length, and the most it was trained for.
  seconds: number;
  mostSeconds: number;
  // Both sides are a multiple of this.
  sizeStep: number;
  mostReferences: number;
  // Runs only with the steps it was made for.
  fixedSteps?: boolean;
  // What its license limits, shown beside it.
  terms?: { text: string; url: string };
}

// The frames it makes for a length: the first count it can make that is at least as long.
export function videoFrames(spec: Pick<VideoSpec, "fps" | "frameStep" | "frameOffset">, seconds: number): number {
  const wanted = Math.round(seconds * spec.fps);
  return spec.frameOffset + Math.max(0, Math.ceil((wanted - spec.frameOffset) / spec.frameStep)) * spec.frameStep;
}

// The sizes offered, by the area models were trained around.
export const videoQualities = [
  { value: "draft", label: "Draft (about 360p, fastest)", area: 640 * 352 },
  { value: "480p", label: "480p", area: 864 * 480 },
  { value: "768p", label: "768p (slowest)", area: 1344 * 768 },
] as const;
export type VideoQuality = (typeof videoQualities)[number]["value"];

const smallestSide = 256;
// A size of the same shape as `w` by `h` with about that area, in the model's steps.
export function videoSize(w: number, h: number, quality: VideoQuality, step: number): { width: number; height: number } {
  const area = videoQualities.find((q) => q.value === quality)!.area;
  const scale = Math.sqrt(area / Math.max(1, w * h));
  const fit = (side: number) => Math.max(Math.ceil(smallestSide / step) * step, Math.round((side * scale) / step) * step);
  return { width: fit(w), height: fit(h) };
}
