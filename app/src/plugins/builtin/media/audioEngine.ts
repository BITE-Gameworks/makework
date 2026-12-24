// Decoding, the mix graph and rendering. Playback and export build the same graph, on a live or an offline context.
import { applySampleEffects, collectSources, connectEffects, effectsTail, isSampleEffectType, type Effect } from "./audioEffects";
import { levelAt, levelPoints, type Region } from "./regions";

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

// The part of the clip a region plays, with its sample effects applied, cached by clip, part and settings.
// Without sample effects it is the clip itself, played from the region's offset.
const processed = new WeakMap<AudioBuffer, Map<string, AudioBuffer>>();
const cacheSize = 32;
export function regionSource(buffer: AudioBuffer, r: Pick<MixRegion, "offset" | "length" | "rate" | "effects">): { buffer: AudioBuffer; offset: number } {
  const active = r.effects.filter((e) => e.on && isSampleEffectType(e.type));
  if (!active.length) return { buffer, offset: r.offset };
  const from = Math.max(0, Math.floor(r.offset * buffer.sampleRate));
  const to = Math.min(buffer.length, Math.max(from + 1, Math.ceil((r.offset + r.length * r.rate) * buffer.sampleRate)));
  const key = `${from}:${to}:${JSON.stringify(active)}`;
  let cache = processed.get(buffer);
  if (!cache) processed.set(buffer, (cache = new Map()));
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
    return { buffer: hit, offset: 0 };
  }
  const data = Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c).slice(from, to));
  const out = applySampleEffects(data, active, buffer.sampleRate);
  const result = new AudioBuffer({ numberOfChannels: out.length, length: out[0]!.length, sampleRate: buffer.sampleRate });
  out.forEach((ch, c) => result.copyToChannel(ch as Float32Array<ArrayBuffer>, c));
  if (cache.size >= cacheSize) cache.delete(cache.keys().next().value!);
  cache.set(key, result);
  return { buffer: result, offset: 0 };
}

export interface MixRegion extends Region { effects: Effect[] }
export interface MixTrack { id: number; gain: number; pan: number; mute: boolean; solo: boolean; mono: boolean; effects: Effect[] }
export interface MixMaster { gain: number; effects: Effect[] }
export interface Mix<R extends MixRegion = MixRegion, T extends MixTrack = MixTrack, M extends MixMaster = MixMaster> {
  timeline: M;
  tracks: T[];
  regions: R[];
  // Decoded sound by clip id.
  buffers: Map<number, AudioBuffer>;
}

export const audible = (tracks: MixTrack[]) => {
  const solo = tracks.some((t) => t.solo);
  return new Set(tracks.filter((t) => (solo ? t.solo : !t.mute)).map((t) => t.id));
};

// Schedules timeline seconds [from, to) to start at the context's `at`, into `output`. Regions stop at `to`, and
// effects' oscillators once the tails have rung out. Returns every source it started.
export function scheduleMix(context: BaseAudioContext, output: AudioNode, mix: Mix, from: number, to: number, at: number, only?: number, meters?: Map<number, AnalyserNode>) {
  const sources: AudioScheduledSourceNode[] = [];
  collectSources(sources, () => buildMix(context, output, mix, from, to, at, sources, only, meters));
  const done = at + to - from + mixTail(mix) + 0.5;
  for (const s of sources) if (s instanceof OscillatorNode) s.stop(done);
  return sources;
}

function buildMix(context: BaseAudioContext, output: AudioNode, mix: Mix, from: number, to: number, at: number, sources: AudioScheduledSourceNode[], only?: number, meters?: Map<number, AnalyserNode>) {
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
    if (meters) {
      const meter = meters.get(track.id) ?? Object.assign(context.createAnalyser(), { fftSize: 1024 });
      meters.set(track.id, meter);
      pan.connect(meter);
    }
    for (const r of mix.regions) {
      const clip = mix.buffers.get(r.clipId);
      const begin = Math.max(r.start, from);
      const end = Math.min(r.start + r.length, to);
      if (r.trackId !== track.id || !clip || end <= begin) continue;
      const { buffer, offset } = regionSource(clip, r);
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.playbackRate.value = r.rate;
      const level = context.createGain();
      setLevel(level.gain, r, from, at);
      connectEffects(context, source.connect(level), r.effects).connect(input);
      source.start(at + begin - from, offset + (begin - r.start) * r.rate, (end - begin) * r.rate);
      sources.push(source);
    }
  }
}

// Region gain with its fades, from timeline second `from` played at context time `at`.
function setLevel(param: AudioParam, r: Region, from: number, at: number) {
  const points = levelPoints(r);
  const begin = Math.max(from, r.start);
  param.setValueAtTime(levelAt(points, begin), at + begin - from);
  for (const [t, v] of points) if (t > begin) param.linearRampToValueAtTime(v, at + t - from);
}

export function mixTail(mix: Mix) {
  const longest = (lists: Effect[][]) => Math.max(0, ...lists.map(effectsTail));
  return Math.min(30, longest(mix.regions.map((r) => r.effects)) + longest(mix.tracks.map((t) => t.effects)) + effectsTail(mix.timeline.effects));
}

export const exportRates = [44100, 48000] as const;

export async function render(mix: Mix, from: number, to: number, options: { only?: number; tail?: boolean; mono?: boolean; rate?: number } = {}) {
  const rate = options.rate ?? sampleRate;
  const seconds = Math.max(0.05, to - from + (options.tail === false ? 0 : mixTail(mix)));
  const context = new OfflineAudioContext(options.mono ? 1 : 2, Math.ceil(seconds * rate), rate);
  scheduleMix(context, context.destination, mix, from, to, 0, options.only);
  return context.startRendering();
}

// A sound at another sample rate, in stereo at most.
export async function resample(buffer: AudioBuffer, rate: number): Promise<AudioBuffer> {
  const context = new OfflineAudioContext(Math.min(2, buffer.numberOfChannels), Math.max(1, Math.ceil(buffer.duration * rate)), rate);
  const source = context.createBufferSource();
  source.buffer = buffer;
  source.connect(context.destination);
  source.start();
  return context.startRendering();
}

// Live playback on one context for the view's life. Each play builds its graph into its own bus, which a stop
// disconnects; loops schedule the next pass ahead of time, so they run on without gaps.
export class Player {
  private context?: AudioContext;
  private analyser?: AnalyserNode;
  private bus?: GainNode;
  private sources = new Set<AudioScheduledSourceNode>();
  private timer = 0;
  private startedAt = 0;
  private meters = new Map<number, AnalyserNode>();
  private samples = new Float32Array(1024);
  private from = 0;
  private loop: { from: number; to: number } | null = null;
  playing = false;

  position() {
    if (!this.playing || !this.context) return this.from;
    const elapsed = Math.max(0, this.context.currentTime - this.startedAt);
    if (!this.loop) return this.from + elapsed;
    const span = this.loop.to - this.loop.from;
    const first = this.loop.to - this.from;
    return elapsed < first ? this.from + elapsed : this.loop.from + ((elapsed - first) % span);
  }

  async play(mix: Mix, from: number, to: number, loop = false, loopStart = from) {
    this.stop();
    this.context ??= new AudioContext({ sampleRate, latencyHint: "interactive" });
    const context = this.context;
    if (context.state === "suspended") await context.resume();
    if (!this.analyser) {
      this.analyser = Object.assign(context.createAnalyser(), { fftSize: 1024 });
      this.analyser.connect(context.destination);
    }
    const bus = context.createGain();
    bus.connect(this.analyser);
    this.bus = bus;
    const at = context.currentTime + 0.03;
    this.keep(scheduleMix(context, bus, mix, from, to, at, undefined, this.meters));
    this.startedAt = at;
    this.from = from;
    this.loop = loop ? { from: loopStart, to } : null;
    this.playing = true;
    if (!loop) return;
    let next = at + to - from;
    // Passes are scheduled a second ahead on a timer, which keeps running in a hidden window.
    this.timer = window.setInterval(() => {
      if (this.bus !== bus) return;
      while (next - context.currentTime < 1) {
        this.keep(scheduleMix(context, bus, mix, loopStart, to, next, undefined, this.meters));
        next += to - loopStart;
      }
    }, 250);
  }

  // Sources still to play or playing, so a stop can end them; each leaves the list when it ends.
  private keep(list: AudioScheduledSourceNode[]) {
    for (const s of list) {
      this.sources.add(s);
      s.addEventListener("ended", () => this.sources.delete(s), { once: true });
    }
  }

  stop(at?: number) {
    if (this.playing) this.from = at ?? this.position();
    else if (at !== undefined) this.from = at;
    clearInterval(this.timer);
    if (this.bus && this.context) {
      // A short fade avoids a click; then the old graph's sources stop and it is let go.
      const bus = this.bus;
      const end = this.context.currentTime + 0.03;
      bus.gain.setTargetAtTime(0, this.context.currentTime, 0.005);
      for (const s of this.sources) {
        try { s.stop(end); } catch { /* already stopped */ }
      }
      this.sources = new Set();
      setTimeout(() => bus.disconnect(), 60);
    }
    this.meters.clear();
    this.bus = undefined;
    this.loop = null;
    this.playing = false;
  }

  close() {
    this.stop();
    void this.context?.close();
    this.context = undefined;
    this.analyser = undefined;
  }

  level(track?: number) {
    const meter = track === undefined ? this.analyser : this.meters.get(track);
    if (!meter || !this.playing) return 0;
    const data = this.samples;
    meter.getFloatTimeDomainData(data);
    return data.reduce((m, x) => Math.max(m, Math.abs(x)), 0);
  }
}
