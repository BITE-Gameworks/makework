// Turning the videos stable-diffusion.cpp makes into files that play everywhere, and cutting and joining those it
// carries on, with the computer's own ffmpeg (docs/ai.md, Video models).
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const mostContinuedSeconds = 60;

// Runs ffmpeg and gives what it wrote about its work.
function ffmpeg(args: string[], signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn("ffmpeg", ["-hide_banner", "-nostdin", "-y", ...args], { windowsHide: true, signal, stdio: ["ignore", "ignore", "pipe"] });
    let said = "";
    child.stderr.on("data", (chunk) => (said = (said + String(chunk)).slice(-20_000)));
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve(said) : reject(new Error(`ffmpeg couldn't convert the video: ${said.trim().split("\n").at(-1) ?? code}`))));
  });
}
// Asked each time until it's there, so installing it needs no restart.
let found = false;
export const hasFfmpeg = async () => (found ||= await ffmpeg(["-version"]).then(() => true, () => false));

const mp4 = ["-c:v", "libx264", "-preset", "medium", "-crf", "16", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709",
  "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart"];
const toBt709 = "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,setsar=1";
const soundRate = 48_000;

async function inFolder<T>(work: (path: (name: string) => string) => Promise<T>): Promise<T> {
  const folder = await mkdtemp(join(tmpdir(), "makework-video-"));
  try {
    return await work((name) => join(folder, name));
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

export const toMp4 = (video: Buffer, signal?: AbortSignal): Promise<Buffer> => inFolder(async (path) => {
  await writeFile(path("in"), video);
  await ffmpeg(["-i", path("in"), "-vf", toBt709, ...mp4, path("out.mp4")], signal);
  return readFile(path("out.mp4"));
});

export interface Continued { width: number; height: number; fps: number; overlap: number }

// Carries on `video`: `make` gets its last `overlap` frames with their sound (an AVI) and gives what follows them, and
// both are joined into one MP4. The video is first made the size and frame rate asked for.
export const continueVideo = (video: Buffer, { width, height, fps, overlap }: Continued, make: (tail: Buffer) => Promise<Buffer>, signal?: AbortSignal): Promise<Buffer> =>
  inFolder(async (path) => {
    await writeFile(path("in"), video);
    const hasSound = await ffmpeg(["-i", path("in"), "-map", "0:a:0", "-t", "0.1", "-f", "null", "-"], signal).then(() => true, () => false);
    signal?.throwIfAborted();
    const avi = ["-c:v", "mjpeg", "-q:v", "2", "-c:a", "pcm_s16le", "-ar", String(soundRate), "-ac", "2", "-f", "avi"];
    const fitted = `fps=${fps},scale=${width}:${height}:force_original_aspect_ratio=increase:flags=lanczos:out_color_matrix=bt601:out_range=pc,crop=${width}:${height},format=yuvj444p,setsar=1`;
    const silence = ["-f", "lavfi", "-i", `anullsrc=r=${soundRate}:cl=stereo`];
    const said = await ffmpeg(["-i", path("in"), ...(hasSound ? [] : silence), "-map", "0:v:0", "-map", hasSound ? "0:a:0" : "1:a:0", "-vf", fitted, "-af", "apad", "-shortest",
      "-t", String(mostContinuedSeconds + 1), ...avi, path("whole.avi")], signal);
    const frames = Number([...said.matchAll(/frame=\s*(\d+)/g)].at(-1)?.[1] ?? 0);
    if (frames < overlap) throw new Error("That video is too short to carry on: it needs about a second.");
    if (frames > mostContinuedSeconds * fps) throw new Error(`That video is too long to carry on: the most is ${mostContinuedSeconds} seconds.`);
    const start = (frames - overlap) / fps;
    await ffmpeg(["-i", path("whole.avi"), "-vf", `trim=start_frame=${frames - overlap},setpts=PTS-STARTPTS,format=yuvj444p`,
      "-af", `atrim=start=${start}:end=${frames / fps},asetpts=PTS-STARTPTS`, ...avi, path("tail.avi")], signal);
    await writeFile(path("added"), await make(await readFile(path("tail.avi"))));
    const sound = (input: number, length: string) => `[${input}:a]aresample=${soundRate},aformat=channel_layouts=stereo${length}`;
    await ffmpeg(["-i", path("whole.avi"), "-i", path("added"), "-filter_complex", [
      `[0:v]${toBt709},settb=1/${fps}[v0]`, `[1:v]${toBt709},settb=1/${fps}[v1]`,
      `${sound(0, `,apad,atrim=end=${frames / fps}`)}[a0]`, `${sound(1, "")}[a1]`,
      "[v0][a0][v1][a1]concat=n=2:v=1:a=1[v][a]",
    ].join(";"), "-map", "[v]", "-map", "[a]", ...mp4, path("out.mp4")], signal);
    return readFile(path("out.mp4"));
  });
