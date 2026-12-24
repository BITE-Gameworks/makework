// Video files from pictures drawn on a canvas, with sound. They have no transparency.
import { encodeWav } from "../wav";

export type VideoContainer = "webm" | "mp4";

export interface VideoExport {
  fps: number;
  count: number;
  sound?: AudioBuffer | null;
  // Makes AAC (an .m4a) where the app itself can't, which MP4 players expect (ChannelContext.convert).
  aac?(sound: Blob, signal?: AbortSignal): Promise<Blob>;
  // Where the file is written as it is made, for long ones. Without it the video is made in memory.
  file?: FileSystemWritableFileStream;
  signal?: AbortSignal;
  onProgress?(share: number): void;
}

const soundBitrate = 192_000;
// Seconds between key frames.
const keyEvery = 2;

// Draws each of `count` frames with `draw(i)` and encodes it. `onProgress` hears the share done. Gives the video, or null
// when it went to a file.
export function exportVideo(container: VideoContainer, canvas: HTMLCanvasElement, options: VideoExport & { file?: undefined }, draw: (i: number) => void | Promise<void>): Promise<Blob>;
export function exportVideo(container: VideoContainer, canvas: HTMLCanvasElement, options: VideoExport, draw: (i: number) => void | Promise<void>): Promise<Blob | null>;
export async function exportVideo(container: VideoContainer, canvas: HTMLCanvasElement, options: VideoExport, draw: (i: number) => void | Promise<void>): Promise<Blob | null> {
  const { fps, count, sound, signal } = options;
  if (typeof VideoEncoder === "undefined") throw new Error("This browser can't make videos: export an animated picture instead.");
  const { BufferTarget, StreamTarget, CanvasSource, Mp4OutputFormat, Output, WebMOutputFormat, Quality, getFirstEncodableVideoCodec } = await import("mediabunny");
  // H.264 needs even sides: the last row and column are doubled.
  const even = (v: number) => (container === "mp4" ? v + (v % 2) : v);
  const [width, height] = [even(canvas.width), even(canvas.height)];
  const sized = width === canvas.width && height === canvas.height ? canvas : Object.assign(document.createElement("canvas"), { width, height });
  const quality = new Quality({ bitrate: Math.round(Math.min(50_000_000, Math.max(1_000_000, width * height * fps * 0.2))) });
  const codec = await getFirstEncodableVideoCodec(container === "mp4" ? ["avc"] : ["vp9", "vp8"], { width, height, quality });
  if (!codec) throw new Error(`This device can't make a ${width} by ${height} ${container === "mp4" ? "MP4" : "WebM"} video: pick a smaller size, or ${container === "mp4" ? "WebM" : "MP4"}.`);

  const memory = options.file ? null : new BufferTarget();
  const target = memory ?? new StreamTarget(options.file as unknown as ConstructorParameters<typeof StreamTarget>[0], { chunked: true });
  const output = new Output({ format: container === "mp4" ? new Mp4OutputFormat({ fastStart: memory ? "in-memory" : false }) : new WebMOutputFormat(), target });
  const pictures = new CanvasSource(sized, { codec, quality, keyFrameInterval: keyEvery, latencyMode: "quality" });
  try {
    output.addVideoTrack(pictures, { frameRate: fps });
    const track = sound && (await soundTrack(container, sound, options));
    if (track) output.addAudioTrack(track.source);
    signal?.throwIfAborted();
    await output.start();
    await track?.write();
    for (let i = 0; i < count; i++) {
      // A break, so the page stays usable.
      await new Promise((done) => setTimeout(done));
      signal?.throwIfAborted();
      await draw(i);
      if (sized !== canvas) {
        const c = sized.getContext("2d")!;
        c.drawImage(canvas, width - canvas.width, height - canvas.height);
        c.drawImage(canvas, 0, 0);
      }
      await pictures.add(i / fps, 1 / fps);
      options.onProgress?.((i + 1) / count);
    }
    await output.finalize();
  } catch (e) {
    if (output.state !== "finalized") await output.cancel().catch(() => {});
    throw e;
  }
  return memory && new Blob([memory.buffer!], { type: `video/${container}` });
}

// The sound as a track: AAC in MP4 and Opus in WebM, or in MP4 too when nothing here makes AAC.
async function soundTrack(container: VideoContainer, sound: AudioBuffer, { aac, signal }: VideoExport) {
  const { AudioBufferSource, Quality, canEncodeAudio } = await import("mediabunny");
  const quality = new Quality({ bitrate: soundBitrate });
  const makesAac = container === "mp4" && (await canEncodeAudio("aac", { numberOfChannels: sound.numberOfChannels, sampleRate: sound.sampleRate, quality }));
  if (container === "mp4" && !makesAac && aac) return packetTrack(await aac(new Blob([encodeWav(sound)], { type: "audio/wav" }), signal));
  const source = new AudioBufferSource({ codec: makesAac ? "aac" : "opus", quality });
  return { source, write: async () => { await source.add(sound); source.close(); } };
}

// A sound file's encoded sound, as it is.
async function packetTrack(file: Blob) {
  const { BlobSource, EncodedAudioPacketSource, EncodedPacketSink, Input, MP4 } = await import("mediabunny");
  const input = new Input({ source: new BlobSource(file), formats: [MP4] });
  const track = await input.getPrimaryAudioTrack();
  const codec = await track?.getCodec();
  const decoderConfig = await track?.getDecoderConfig();
  if (!track || !codec || !decoderConfig) throw new Error("The sound couldn't be put in the video.");
  const source = new EncodedAudioPacketSource(codec);
  return {
    source,
    write: async () => {
      for await (const packet of new EncodedPacketSink(track).packets()) await source.add(packet, { decoderConfig });
      source.close();
      input.dispose();
    },
  };
}
