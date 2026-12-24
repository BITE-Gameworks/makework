// Exact frames and sound out of a video file.
import type { InputVideoTrack, VideoSample } from "mediabunny";

export interface Video {
  duration: number;   // seconds
  width: number;      // as shown, turned the way the file says
  height: number;
  fps: number;
  hasSound: boolean;
  // The frame showing at a time: the first before the start, the last after the end. The caller closes it.
  frameAt(time: number): Promise<VideoSample>;
  // The frames showing at times in order, each decoded once; for playing and export. Whoever takes them closes them.
  frames(times: Iterable<number>): AsyncGenerator<VideoSample, void, unknown>;
  // Every frame from the one showing at `time` on. Whoever takes them closes them.
  from(time: number): AsyncGenerator<{ frame: VideoSample; at: number }, void, unknown>;
  // All of the sound, starting with the picture. Null without any.
  sound(): Promise<AudioBuffer | null>;
  close(): void;
}

// Files keep times rounded, to a millisecond in some, so a frame may start just after the time worked out for it.
const rounding = 0.001;

// Opens a file, or a URL read in the parts needed. `convert` gives the URL of a copy the app can decode.
export async function openVideo(source: Blob | string, convert?: () => Promise<string>): Promise<Video> {
  const { BlobSource, Input, MATROSKA, MP4, QTFF, UrlSource, WEBM } = await import("mediabunny");
  const input = new Input({ source: typeof source === "string" ? new UrlSource(source) : new BlobSource(source), formats: [MP4, QTFF, WEBM, MATROSKA] });
  try {
    const track = (await input.canRead()) ? await input.getPrimaryVideoTrack() : null;
    const sound = track && (await input.getPrimaryAudioTrack());
    if (track && (await track.canDecode()) && (!sound || (await sound.canDecode()))) return await readable(input, track);
  } catch (e) {
    input.dispose();
    throw e;
  }
  input.dispose();
  if (!convert) throw new Error("This video's format can't be read here.");
  return openVideo(await convert());
}

async function readable(input: { dispose(): void; getPrimaryAudioTrack(): ReturnType<import("mediabunny").Input["getPrimaryAudioTrack"]> }, track: InputVideoTrack): Promise<Video> {
  const { AudioBufferSink, VideoSampleSink } = await import("mediabunny");
  const sink = new VideoSampleSink(track);
  const audio = await input.getPrimaryAudioTrack();
  const [start, end, stats] = [await track.getFirstTimestamp(), await track.computeDuration(), await track.computePacketStats(120)];
  const place = (time: number) => Math.max(start, time + start + rounding);
  const shown = (frame: VideoSample | null) => {
    if (!frame) throw new Error("This video's picture couldn't be read.");
    return frame;
  };
  return {
    duration: end - start,
    width: await track.getDisplayWidth(),
    height: await track.getDisplayHeight(),
    fps: Math.round(stats.averagePacketRate * 1000) / 1000,
    hasSound: !!audio,
    frameAt: async (time) => shown(await sink.getSample(place(time))),
    async *frames(times) {
      const places = function* () { for (const time of times) yield place(time); };
      for await (const frame of sink.samplesAtTimestamps(places())) yield shown(frame);
    },
    async *from(time) {
      for await (const frame of sink.samples(place(time))) yield { frame, at: frame.timestamp - start };
    },
    async sound() {
      if (!audio) return null;
      const rate = await audio.getSampleRate();
      const whole = new AudioBuffer({ numberOfChannels: await audio.getNumberOfChannels(), sampleRate: rate, length: Math.max(1, Math.ceil((await audio.computeDuration() - start) * rate)) });
      for await (const { buffer, timestamp } of new AudioBufferSink(audio).buffers()) {
        const at = Math.round((timestamp - start) * rate);
        for (let c = 0; c < whole.numberOfChannels; c++) {
          const part = buffer.getChannelData(c).subarray(Math.max(0, -at));
          const left = whole.length - Math.max(0, at);
          if (left > 0) whole.copyToChannel(part.subarray(0, left), c, Math.max(0, at));
        }
      }
      return whole;
    },
    close: () => input.dispose(),
  };
}
