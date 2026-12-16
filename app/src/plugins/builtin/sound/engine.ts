// Decoding, the mix graph and rendering. Playback and export build the same graph, on a live or an offline context.
import { applySampleEffects, connectEffects, effectsTail, type Effect } from "./effects";
import type { Region, Timeline, Track } from "./model";

export const sampleRate = 44100;
const peakBlock = 256;

// Per channel, each block's lowest and highest sample.
export interface Peaks { block: number; rate: number; min: Float32Array[]; max: Float32Array[] }

let decoder: OfflineAudioContext | undefined;

export async function decode(blob: Blob): Promise<AudioBuffer> {
  decoder ??= new OfflineAudioContext(2, 1, sampleRate);
  return decoder.decodeAudioData(await blob.arrayBuffer());
}

export function peaksOf(buffer: AudioBuffer): Peaks {
  const n = Math.ceil(buffer.length / peakBlock);
  const min: Float32Array[] = [];
  const max: Float32Array[] = [];
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const ch = buffer.getChannelData(c);
    const lows = new Float32Array(n);
    const highs = new Float32Array(n);
    for (let b = 0; b < n; b++) {
      let lo = 0;
      let hi = 0;
      for (let i = b * peakBlock, end = Math.min(ch.length, i + peakBlock); i < end; i++) {
        const x = ch[i]!;
        if (x < lo) lo = x;
        if (x > hi) hi = x;
      }
      lows[b] = lo;
      highs[b] = hi;
    }
    min.push(lows);
    max.push(highs);
  }
  return { block: peakBlock, rate: buffer.sampleRate, min, max };
}

// Draws source seconds [from, to) across the canvas: each channel in its own band, or all in one when `mono`.
export function drawPeaks(canvas: HTMLCanvasElement, peaks: Peaks, from: number, to: number, color: string, gain = 1, mono = false) {
  const ratio = window.devicePixelRatio || 1;
  const width = Math.max(1, Math.round(canvas.clientWidth * ratio));
  const height = Math.max(1, Math.round(canvas.clientHeight * ratio));
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  const g = canvas.getContext("2d")!;
  g.clearRect(0, 0, width, height);
  g.fillStyle = color;
  const perPixel = ((to - from) * peaks.rate) / peaks.block / width;
  const start = (from * peaks.rate) / peaks.block;
  const channels = mono ? [peaks.min.map((_, c) => c)] : peaks.min.map((_, c) => [c]);
  const band = height / channels.length;
  channels.forEach((group, row) => {
    const mid = band * row + band / 2;
    const half = band / 2 - (channels.length > 1 ? 1 : 0);
    for (let x = 0; x < width; x++) {
      const a = Math.floor(start + x * perPixel);
      const b = Math.max(a + 1, Math.floor(start + (x + 1) * perPixel));
      let lo = 0;
      let hi = 0;
      for (const c of group) {
        const lows = peaks.min[c]!;
        const highs = peaks.max[c]!;
        for (let i = Math.max(0, a); i < Math.min(lows.length, b); i++) {
          if (lows[i]! < lo) lo = lows[i]!;
          if (highs[i]! > hi) hi = highs[i]!;
        }
      }
      const top = mid - Math.min(1, hi * gain) * half;
      const bottom = mid - Math.max(-1, lo * gain) * half;
      g.fillRect(x, top, 1, Math.max(1, bottom - top));
    }
  });
  if (channels.length > 1) {
    g.globalAlpha = 0.25;
    for (let row = 1; row < channels.length; row++) g.fillRect(0, Math.round(band * row), width, 1);
    g.globalAlpha = 1;
  }
}

// The clip with its region's sample effects applied, cached by clip and effect settings.
const processed = new WeakMap<AudioBuffer, Map<string, AudioBuffer>>();
export function withSampleEffects(buffer: AudioBuffer, effects: Effect[]): AudioBuffer {
  const key = JSON.stringify(effects.filter((e) => e.on));
  let cache = processed.get(buffer);
  if (!cache) processed.set(buffer, (cache = new Map()));
  const hit = cache.get(key);
  if (hit) return hit;
  const data = Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c));
  const out = applySampleEffects(data, effects, buffer.sampleRate);
  let result = buffer;
  if (out !== data) {
    result = new AudioBuffer({ numberOfChannels: out.length, length: out[0]!.length, sampleRate: buffer.sampleRate });
    out.forEach((ch, c) => result.copyToChannel(ch as Float32Array<ArrayBuffer>, c));
  }
  if (cache.size > 8) cache.delete(cache.keys().next().value!);
  cache.set(key, result);
  return result;
}

export interface Mix {
  timeline: Timeline;
  tracks: Track[];
  regions: Region[];
  buffers: Map<number, AudioBuffer>;
}

export const audible = (tracks: Track[]) => {
  const solo = tracks.some((t) => t.solo);
  return new Set(tracks.filter((t) => (solo ? t.solo : !t.mute)).map((t) => t.id));
};

// Schedules timeline seconds [from, to) to start at the context's `at`, into `output`.
export function scheduleMix(context: BaseAudioContext, output: AudioNode, mix: Mix, from: number, to: number, at: number, only?: number) {
  const master = context.createGain();
  master.gain.value = only === undefined ? mix.timeline.gain : 1;
  const masterIn = context.createGain();
  connectEffects(context, masterIn, only === undefined ? mix.timeline.effects : []).connect(master).connect(output);
  const playing = only === undefined ? audible(mix.tracks) : new Set([only]);
  for (const track of mix.tracks) {
    if (!playing.has(track.id)) continue;
    const input = context.createGain();
    if (track.mono) Object.assign(input, { channelCount: 1, channelCountMode: "explicit", channelInterpretation: "speakers" });
    const gain = context.createGain();
    gain.gain.value = track.gain;
    const pan = context.createStereoPanner();
    pan.pan.value = track.pan;
    connectEffects(context, input, track.effects).connect(gain).connect(pan).connect(masterIn);
    for (const r of mix.regions) {
      const buffer = mix.buffers.get(r.clipId);
      if (r.trackId !== track.id || !buffer || r.start >= to || r.start + r.length <= from) continue;
      const source = context.createBufferSource();
      source.buffer = withSampleEffects(buffer, r.effects);
      source.playbackRate.value = r.rate;
      const level = context.createGain();
      fades(level.gain, r, at - from);
      connectEffects(context, source.connect(level), r.effects).connect(input);
      const skip = Math.max(0, from - r.start);
      source.start(at + Math.max(0, r.start - from), r.offset + skip * r.rate, (r.length - skip) * r.rate);
    }
  }
  return master;
}

// Region gain with its fades, in context time (`shift` turns timeline seconds into context seconds).
function fades(param: AudioParam, r: Region, shift: number) {
  const start = r.start + shift;
  const end = start + r.length;
  const fadeIn = Math.min(r.fadeIn, r.length);
  const fadeOut = Math.min(r.fadeOut, r.length - fadeIn);
  param.setValueAtTime(fadeIn > 0 ? 0 : r.gain, Math.max(0, start));
  if (fadeIn > 0) param.linearRampToValueAtTime(r.gain, Math.max(0, start + fadeIn));
  if (fadeOut > 0) {
    param.setValueAtTime(r.gain, Math.max(0, end - fadeOut));
    param.linearRampToValueAtTime(0, Math.max(0, end));
  }
}

export function mixTail(mix: Mix) {
  const longest = (lists: Effect[][]) => Math.max(0, ...lists.map(effectsTail));
  return Math.min(30, longest(mix.regions.map((r) => r.effects)) + longest(mix.tracks.map((t) => t.effects)) + effectsTail(mix.timeline.effects));
}

export async function render(mix: Mix, from: number, to: number, options: { only?: number; tail?: boolean; mono?: boolean } = {}) {
  const seconds = Math.max(0.05, to - from + (options.tail === false ? 0 : mixTail(mix)));
  const context = new OfflineAudioContext(options.mono ? 1 : 2, Math.ceil(seconds * sampleRate), sampleRate);
  scheduleMix(context, context.destination, mix, from, to, 0, options.only);
  return context.startRendering();
}

// Live playback of a mix from a position, with an analyser for the level meter. Each play gets its own context,
// so oscillators inside effects stop with it.
export class Player {
  private context?: AudioContext;
  private analyser?: AnalyserNode;
  private startedAt = 0;
  private from = 0;
  playing = false;

  position() {
    return this.playing && this.context ? this.from + this.context.currentTime - this.startedAt : this.from;
  }

  async play(mix: Mix, from: number, to: number) {
    this.stop();
    const context = new AudioContext({ sampleRate, latencyHint: "interactive" });
    this.context = context;
    if (context.state === "suspended") await context.resume();
    this.analyser = Object.assign(context.createAnalyser(), { fftSize: 1024 });
    this.analyser.connect(context.destination);
    const at = context.currentTime + 0.03;
    scheduleMix(context, this.analyser, mix, from, to, at);
    this.startedAt = at;
    this.from = from;
    this.playing = true;
  }

  stop(at?: number) {
    if (this.playing) this.from = at ?? this.position();
    else if (at !== undefined) this.from = at;
    void this.context?.close();
    this.context = undefined;
    this.analyser = undefined;
    this.playing = false;
  }

  level() {
    if (!this.analyser || !this.playing) return 0;
    const data = new Float32Array(this.analyser.fftSize);
    this.analyser.getFloatTimeDomainData(data);
    return data.reduce((m, x) => Math.max(m, Math.abs(x)), 0);
  }
}
