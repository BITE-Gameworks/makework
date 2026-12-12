// Video files from pictures drawn on a canvas, encoded by the browser (WebCodecs). They have no transparency.
import { mp4 } from "./mp4";
import { webm } from "./webm";

export interface VideoFrameData { data: Uint8Array; key: boolean }   // one frame's encoded bytes
export type VideoContainer = "webm" | "mp4";

// Tried in order. H.264's names end in the level, which says how large the video may be.
const codecs: Record<VideoContainer, string[]> = {
  webm: ["vp09.00.51.08", "vp8"],
  mp4: ["avc1.640028", "avc1.640033", "avc1.4d0033", "avc1.42001f"],
};
// Seconds between key frames.
const keyEvery = 2;

// Draws each of `count` frames with `draw(i)` and encodes it. `onProgress` hears the share done.
export async function encodeVideo(container: VideoContainer, canvas: HTMLCanvasElement,
  options: { fps: number; count: number; signal?: AbortSignal; onProgress?(share: number): void }, draw: (i: number) => void): Promise<Blob> {
  const { fps, count, signal } = options;
  if (typeof VideoEncoder === "undefined") throw new Error("This browser can't make videos: export an animated picture instead.");
  // H.264 needs even sides: the last row and column are doubled.
  const even = (v: number) => (container === "mp4" ? v + (v % 2) : v);
  const [width, height] = [even(canvas.width), even(canvas.height)];
  const sized = width === canvas.width && height === canvas.height ? canvas : Object.assign(document.createElement("canvas"), { width, height });
  const bitrate = Math.round(Math.min(50_000_000, Math.max(1_000_000, width * height * fps * 0.2)));
  let config: VideoEncoderConfig | null = null;
  for (const codec of codecs[container]) {
    const wanted: VideoEncoderConfig = { codec, width, height, bitrate, framerate: fps, latencyMode: "quality", ...(container === "mp4" ? { avc: { format: "avc" } } : {}) };
    if ((await VideoEncoder.isConfigSupported(wanted).catch(() => null))?.supported) {
      config = wanted;
      break;
    }
  }
  if (!config) throw new Error(`This device can't make a ${width} by ${height} ${container === "mp4" ? "MP4" : "WebM"} video: pick a smaller size, or ${container === "mp4" ? "WebM" : "MP4"}.`);

  const frames: VideoFrameData[] = [];
  let decoder: VideoDecoderConfig | undefined;
  let failed: Error | null = null;
  const encoder = new VideoEncoder({
    output(chunk, info) {
      decoder ??= info?.decoderConfig;
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      frames.push({ data, key: chunk.type === "key" });
    },
    error: (e) => (failed = e),
  });
  try {
    encoder.configure(config);
    const keyFrames = Math.max(1, Math.round(fps * keyEvery));
    for (let i = 0; i < count; i++) {
      // Breaks, so the page stays usable and the encoder keeps up.
      do await new Promise((done) => setTimeout(done)); while (encoder.encodeQueueSize > 4 && !failed && !signal?.aborted);
      signal?.throwIfAborted();
      if (failed) throw failed;
      draw(i);
      if (sized !== canvas) {
        const c = sized.getContext("2d")!;
        c.drawImage(canvas, width - canvas.width, height - canvas.height);
        c.drawImage(canvas, 0, 0);
      }
      const frame = new VideoFrame(sized, { timestamp: Math.round((i * 1e6) / fps), duration: Math.round(1e6 / fps) });
      encoder.encode(frame, { keyFrame: i % keyFrames === 0 });
      frame.close();
      options.onProgress?.((i + 1) / count);
    }
    await encoder.flush();
    if (failed) throw failed;
  } finally {
    if (encoder.state !== "closed") encoder.close();
  }
  if (container === "webm") return webm(width, height, config.codec === "vp8" ? "V_VP8" : "V_VP9", fps, frames);
  const setup = decoder?.description;
  if (!setup) throw new Error("The video couldn't be put in an MP4 file: export WebM instead.");
  const bytes = ArrayBuffer.isView(setup) ? new Uint8Array(setup.buffer, setup.byteOffset, setup.byteLength) : new Uint8Array(setup);
  return mp4(width, height, fps, frames, bytes, decoder?.colorSpace);
}
