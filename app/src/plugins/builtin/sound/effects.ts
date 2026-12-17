// Effects for regions, tracks and the master bus. Sample effects change the decoded samples before playback;
// node effects build a Web Audio chain, so playback and export sound the same.

export interface Param { id: string; label: string; min: number; max: number; value: number; step?: number; unit?: string; curved?: boolean }
export interface Effect { type: string; on: boolean; values: Record<string, number> }
export type Channels = Float32Array[];

interface Base { type: string; label: string; group: string; params: Param[] }
interface SampleEffect extends Base { samples(data: Channels, values: Record<string, number>, rate: number): Channels }
interface NodeEffect extends Base {
  // Extra seconds the effect keeps sounding after its input ends.
  tail?(values: Record<string, number>): number;
  build(context: BaseAudioContext, values: Record<string, number>): { input: AudioNode; output: AudioNode };
}
export type EffectKind = SampleEffect | NodeEffect;

const p = (id: string, label: string, min: number, max: number, value: number, extra: Partial<Param> = {}): Param =>
  ({ id, label, min, max, value, ...extra });
const mix = p("mix", "Mix", 0, 1, 0.35, { step: 0.01, unit: "%" });

const map = (data: Channels, f: (x: number, i: number, c: number) => number) =>
  data.map((ch, c) => Float32Array.from(ch, (x, i) => f(x, i, c)));

function peak(data: Channels) {
  let max = 0;
  for (const ch of data) for (const x of ch) max = Math.max(max, Math.abs(x));
  return max;
}

function filter(type: BiquadFilterType, frequency: Param, extra: Param[] = []): Omit<NodeEffect, "type" | "label" | "group"> {
  return {
    params: [frequency, ...extra],
    build(context, v) {
      const node = context.createBiquadFilter();
      node.type = type;
      node.frequency.value = v.frequency!;
      if (v.q !== undefined) node.Q.value = v.q;
      if (v.gain !== undefined) node.gain.value = v.gain;
      return { input: node, output: node };
    },
  };
}

// A dry and a wet path summed: `wet` gets the input and returns the effect's output.
function blend(context: BaseAudioContext, amount: number, wet: (input: AudioNode) => AudioNode) {
  const input = context.createGain();
  const output = context.createGain();
  const dry = context.createGain();
  const wetGain = context.createGain();
  dry.gain.value = 1 - amount;
  wetGain.gain.value = amount;
  input.connect(dry).connect(output);
  wet(input).connect(wetGain).connect(output);
  return { input, output };
}

// Oscillators started while a graph is built, so its owner can stop them (they never end on their own).
let started: AudioScheduledSourceNode[] | null = null;
export function collectSources<T>(list: AudioScheduledSourceNode[], build: () => T): T {
  const outer = started;
  started = list;
  try { return build(); } finally { started = outer; }
}

function lfo(context: BaseAudioContext, rate: number, depth: number, target: AudioParam) {
  const osc = context.createOscillator();
  const amount = context.createGain();
  osc.frequency.value = rate;
  amount.gain.value = depth;
  osc.connect(amount).connect(target);
  osc.start();
  started?.push(osc);
}

function impulse(context: BaseAudioContext, seconds: number, decay: number, brightness: number) {
  const length = Math.max(1, Math.round(context.sampleRate * seconds));
  const buffer = context.createBuffer(2, length, context.sampleRate);
  let seed = 1;
  const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  for (let c = 0; c < 2; c++) {
    const data = buffer.getChannelData(c);
    let low = 0;
    for (let i = 0; i < length; i++) {
      low += (random() - low) * brightness;
      data[i] = low * (1 - i / length) ** decay;
    }
  }
  return buffer;
}

function curve(drive: number, kind: "soft" | "hard" | "fold") {
  const n = 2048;
  const k = 1 + drive * 50;
  return Float32Array.from({ length: n }, (_, i) => {
    const x = (i / (n - 1)) * 2 - 1;
    if (kind === "hard") return Math.max(-1, Math.min(1, x * k));
    if (kind === "fold") return Math.sin(x * (1 + drive * 8) * Math.PI / 2);
    return Math.tanh(x * k) / Math.tanh(k);
  });
}

export const effectKinds: EffectKind[] = [
  // Level and shape
  { type: "gain", label: "Amplify", group: "Level", params: [p("db", "Gain", -24, 24, 0, { step: 0.5, unit: "dB" })],
    build(c, v) { const g = c.createGain(); g.gain.value = 10 ** (v.db! / 20); return { input: g, output: g }; } },
  { type: "normalize", label: "Normalize", group: "Level", params: [p("db", "Peak", -12, 0, -1, { step: 0.5, unit: "dB" })],
    samples(d, v) { const m = peak(d); const k = m ? 10 ** (v.db! / 20) / m : 1; return map(d, (x) => x * k); } },
  { type: "compressor", label: "Compressor", group: "Level",
    params: [p("threshold", "Threshold", -60, 0, -24, { unit: "dB" }), p("ratio", "Ratio", 1, 20, 4, { step: 0.5 }),
      p("attack", "Attack", 0, 0.5, 0.003, { step: 0.001, unit: "s" }), p("release", "Release", 0.01, 1, 0.25, { step: 0.01, unit: "s" }),
      p("makeup", "Makeup", 0, 24, 6, { step: 0.5, unit: "dB" })],
    build(c, v) {
      const comp = c.createDynamicsCompressor();
      comp.threshold.value = v.threshold!; comp.ratio.value = v.ratio!; comp.attack.value = v.attack!; comp.release.value = v.release!;
      const makeup = c.createGain(); makeup.gain.value = 10 ** (v.makeup! / 20);
      comp.connect(makeup);
      return { input: comp, output: makeup };
    } },
  { type: "limiter", label: "Limiter", group: "Level", params: [p("ceiling", "Ceiling", -12, 0, -1, { step: 0.5, unit: "dB" })],
    build(c, v) {
      const comp = c.createDynamicsCompressor();
      comp.threshold.value = v.ceiling!; comp.knee.value = 0; comp.ratio.value = 20; comp.attack.value = 0.001; comp.release.value = 0.05;
      return { input: comp, output: comp };
    } },
  { type: "gate", label: "Noise gate", group: "Level",
    params: [p("threshold", "Threshold", -80, -10, -45, { unit: "dB" }), p("hold", "Hold", 0.005, 0.5, 0.05, { step: 0.005, unit: "s" })],
    samples(d, v, rate) {
      const limit = 10 ** (v.threshold! / 20);
      const hold = Math.round(v.hold! * rate);
      const smooth = Math.exp(-1 / (0.005 * rate));
      const n = d[0]?.length ?? 0;
      const open = new Float32Array(n);
      let last = -Infinity;
      let level = 0;
      for (let i = 0; i < n; i++) {
        if (d.some((ch) => Math.abs(ch[i]!) > limit)) last = i;
        level = (i - last <= hold ? 1 : 0) * (1 - smooth) + level * smooth;
        open[i] = level;
      }
      return map(d, (x, i) => x * open[i]!);
    } },
  { type: "tremolo", label: "Tremolo", group: "Level",
    params: [p("rate", "Rate", 0.1, 20, 5, { step: 0.1, unit: "Hz", curved: true }), p("depth", "Depth", 0, 1, 0.6, { step: 0.01, unit: "%" })],
    build(c, v) {
      const g = c.createGain();
      g.gain.value = 1 - v.depth! / 2;
      lfo(c, v.rate!, v.depth! / 2, g.gain);
      return { input: g, output: g };
    } },
  // Filters and tone
  { type: "lowpass", label: "Low pass", group: "Filter",
    ...filter("lowpass", p("frequency", "Cutoff", 20, 20000, 2000, { unit: "Hz", curved: true }), [p("q", "Resonance", 0.1, 20, 0.7, { step: 0.1 })]) },
  { type: "highpass", label: "High pass", group: "Filter",
    ...filter("highpass", p("frequency", "Cutoff", 20, 20000, 200, { unit: "Hz", curved: true }), [p("q", "Resonance", 0.1, 20, 0.7, { step: 0.1 })]) },
  { type: "bandpass", label: "Band pass", group: "Filter",
    ...filter("bandpass", p("frequency", "Center", 20, 20000, 1000, { unit: "Hz", curved: true }), [p("q", "Width", 0.1, 20, 1, { step: 0.1 })]) },
  { type: "notch", label: "Notch", group: "Filter",
    ...filter("notch", p("frequency", "Center", 20, 20000, 60, { unit: "Hz", curved: true }), [p("q", "Width", 0.1, 30, 10, { step: 0.1 })]) },
  { type: "eq", label: "3-band EQ", group: "Filter",
    params: [p("low", "Low", -18, 18, 0, { step: 0.5, unit: "dB" }), p("mid", "Mid", -18, 18, 0, { step: 0.5, unit: "dB" }),
      p("midFrequency", "Mid freq", 200, 8000, 1000, { unit: "Hz", curved: true }), p("high", "High", -18, 18, 0, { step: 0.5, unit: "dB" })],
    build(c, v) {
      const low = c.createBiquadFilter(); low.type = "lowshelf"; low.frequency.value = 250; low.gain.value = v.low!;
      const mid = c.createBiquadFilter(); mid.type = "peaking"; mid.frequency.value = v.midFrequency!; mid.Q.value = 1; mid.gain.value = v.mid!;
      const high = c.createBiquadFilter(); high.type = "highshelf"; high.frequency.value = 4000; high.gain.value = v.high!;
      low.connect(mid).connect(high);
      return { input: low, output: high };
    } },
  { type: "telephone", label: "Telephone", group: "Filter", params: [p("drive", "Grit", 0, 1, 0.3, { step: 0.01, unit: "%" })],
    build(c, v) {
      const hp = c.createBiquadFilter(); hp.type = "highpass"; hp.frequency.value = 400;
      const lp = c.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 3200;
      const shaper = c.createWaveShaper(); shaper.curve = curve(v.drive!, "soft");
      hp.connect(lp).connect(shaper);
      return { input: hp, output: shaper };
    } },
  { type: "autowah", label: "Filter sweep", group: "Filter",
    params: [p("rate", "Rate", 0.05, 10, 0.5, { step: 0.05, unit: "Hz", curved: true }), p("frequency", "Center", 100, 5000, 800, { unit: "Hz", curved: true }),
      p("depth", "Depth", 0, 1, 0.8, { step: 0.01, unit: "%" }), p("q", "Resonance", 0.5, 20, 6, { step: 0.1 })],
    build(c, v) {
      const f = c.createBiquadFilter(); f.type = "bandpass"; f.frequency.value = v.frequency!; f.Q.value = v.q!;
      lfo(c, v.rate!, v.frequency! * v.depth! * 0.9, f.frequency);
      return { input: f, output: f };
    } },
  // Time and space
  { type: "echo", label: "Echo", group: "Space",
    params: [p("time", "Delay", 0.02, 2, 0.3, { step: 0.01, unit: "s" }), p("feedback", "Feedback", 0, 0.95, 0.4, { step: 0.01, unit: "%" }), mix],
    tail: (v) => v.time! * Math.min(40, Math.ceil(Math.log(0.001) / Math.log(Math.max(0.01, v.feedback!)))),
    build(c, v) {
      return blend(c, v.mix!, (input) => {
        const delay = c.createDelay(2); delay.delayTime.value = v.time!;
        const fb = c.createGain(); fb.gain.value = v.feedback!;
        input.connect(delay).connect(fb).connect(delay);
        return delay;
      });
    } },
  { type: "pingpong", label: "Ping-pong delay", group: "Space",
    params: [p("time", "Delay", 0.02, 1.5, 0.25, { step: 0.01, unit: "s" }), p("feedback", "Feedback", 0, 0.9, 0.5, { step: 0.01, unit: "%" }), mix],
    tail: (v) => v.time! * 2 * Math.min(30, Math.ceil(Math.log(0.001) / Math.log(Math.max(0.01, v.feedback!)))),
    build(c, v) {
      return blend(c, v.mix!, (input) => {
        const left = c.createDelay(2); const right = c.createDelay(2);
        left.delayTime.value = right.delayTime.value = v.time!;
        const fb = c.createGain(); fb.gain.value = v.feedback!;
        const merger = c.createChannelMerger(2);
        const mono = c.createGain(); mono.channelCount = 1; mono.channelCountMode = "explicit";
        input.connect(mono).connect(left);
        left.connect(right).connect(fb).connect(left);
        left.connect(merger, 0, 0);
        right.connect(merger, 0, 1);
        return merger;
      });
    } },
  { type: "reverb", label: "Reverb", group: "Space",
    params: [p("size", "Size", 0.2, 8, 2, { step: 0.1, unit: "s" }), p("decay", "Decay", 0.5, 8, 3, { step: 0.1 }),
      p("brightness", "Brightness", 0.05, 1, 0.6, { step: 0.01, unit: "%" }), mix],
    tail: (v) => v.size!,
    build(c, v) {
      return blend(c, v.mix!, (input) => {
        const conv = c.createConvolver();
        conv.buffer = impulse(c, v.size!, v.decay!, v.brightness!);
        input.connect(conv);
        return conv;
      });
    } },
  { type: "chorus", label: "Chorus", group: "Space",
    params: [p("rate", "Rate", 0.05, 5, 0.8, { step: 0.05, unit: "Hz" }), p("depth", "Depth", 0, 0.01, 0.003, { step: 0.0005, unit: "s" }), p("mix", "Mix", 0, 1, 0.5, { step: 0.01, unit: "%" })],
    build(c, v) {
      return blend(c, v.mix!, (input) => {
        const delay = c.createDelay(0.1); delay.delayTime.value = 0.02;
        lfo(c, v.rate!, v.depth!, delay.delayTime);
        input.connect(delay);
        return delay;
      });
    } },
  { type: "flanger", label: "Flanger", group: "Space",
    params: [p("rate", "Rate", 0.05, 5, 0.25, { step: 0.05, unit: "Hz" }), p("depth", "Depth", 0, 0.005, 0.002, { step: 0.0001, unit: "s" }),
      p("feedback", "Feedback", 0, 0.9, 0.6, { step: 0.01, unit: "%" }), p("mix", "Mix", 0, 1, 0.5, { step: 0.01, unit: "%" })],
    build(c, v) {
      return blend(c, v.mix!, (input) => {
        const delay = c.createDelay(0.05); delay.delayTime.value = 0.003;
        const fb = c.createGain(); fb.gain.value = v.feedback!;
        lfo(c, v.rate!, v.depth!, delay.delayTime);
        input.connect(delay).connect(fb).connect(delay);
        return delay;
      });
    } },
  { type: "phaser", label: "Phaser", group: "Space",
    params: [p("rate", "Rate", 0.05, 5, 0.4, { step: 0.05, unit: "Hz" }), p("frequency", "Center", 200, 4000, 1000, { unit: "Hz", curved: true }),
      p("mix", "Mix", 0, 1, 0.5, { step: 0.01, unit: "%" })],
    build(c, v) {
      return blend(c, v.mix!, (input) => {
        let last: AudioNode = input;
        for (let i = 0; i < 4; i++) {
          const ap = c.createBiquadFilter(); ap.type = "allpass"; ap.frequency.value = v.frequency! * (1 + i * 0.5);
          lfo(c, v.rate!, v.frequency! * 0.7, ap.frequency);
          last = last.connect(ap);
        }
        return last;
      });
    } },
  { type: "widen", label: "Stereo width", group: "Space", params: [p("width", "Width", 0, 2, 1.5, { step: 0.01, unit: "%" })],
    build(c, v) {
      const input = c.createChannelSplitter(2);
      const merger = c.createChannelMerger(2);
      const side = v.width! / 2;
      const mid = 0.5;
      const ll = c.createGain(); ll.gain.value = mid + side;
      const lr = c.createGain(); lr.gain.value = mid - side;
      const rl = c.createGain(); rl.gain.value = mid - side;
      const rr = c.createGain(); rr.gain.value = mid + side;
      input.connect(ll, 0); input.connect(rl, 0); input.connect(lr, 1); input.connect(rr, 1);
      ll.connect(merger, 0, 0); lr.connect(merger, 0, 0); rl.connect(merger, 0, 1); rr.connect(merger, 0, 1);
      return { input, output: merger };
    } },
  // Character
  { type: "distortion", label: "Distortion", group: "Character",
    params: [p("drive", "Drive", 0, 1, 0.4, { step: 0.01, unit: "%" }), p("style", "Soft, hard, fold", 0, 2, 0, { step: 1 }), p("tone", "Tone", 500, 16000, 6000, { unit: "Hz", curved: true }),
      p("mix", "Mix", 0, 1, 1, { step: 0.01, unit: "%" })],
    build(c, v) {
      return blend(c, v.mix!, (input) => {
        const shaper = c.createWaveShaper();
        shaper.curve = curve(v.drive!, (["soft", "hard", "fold"] as const)[v.style!] ?? "soft");
        shaper.oversample = "4x";
        const tone = c.createBiquadFilter(); tone.type = "lowpass"; tone.frequency.value = v.tone!;
        input.connect(shaper).connect(tone);
        return tone;
      });
    } },
  { type: "bitcrush", label: "Bitcrusher", group: "Character",
    params: [p("bits", "Bits", 1, 16, 8, { step: 1 }), p("downsample", "Downsample", 1, 40, 4, { step: 1 })],
    samples(d, v) {
      const levels = 2 ** (v.bits! - 1);
      const hold = Math.max(1, Math.round(v.downsample!));
      return d.map((ch) => {
        const out = new Float32Array(ch.length);
        for (let i = 0; i < ch.length; i += hold) {
          const x = Math.round(ch[i]! * levels) / levels;
          out.fill(x, i, Math.min(ch.length, i + hold));
        }
        return out;
      });
    } },
  { type: "ringmod", label: "Ring modulator", group: "Character",
    params: [p("frequency", "Frequency", 1, 2000, 30, { unit: "Hz", curved: true }), p("mix", "Mix", 0, 1, 1, { step: 0.01, unit: "%" })],
    samples(d, v, rate) {
      const w = (2 * Math.PI * v.frequency!) / rate;
      return map(d, (x, i) => x * (1 - v.mix! + v.mix! * Math.sin(w * i)));
    } },
  { type: "robot", label: "Robot", group: "Character", params: [p("frequency", "Pitch", 30, 400, 110, { unit: "Hz" })],
    samples(d, v, rate) {
      const period = Math.round(rate / v.frequency!);
      return d.map((ch) => {
        const out = new Float32Array(ch.length);
        for (let i = 0; i < ch.length; i++) out[i] = ch[i - (i % period)]! * 0.6 + ch[i]! * 0.4;
        return out;
      });
    } },
  // Edit
  { type: "reverse", label: "Reverse", group: "Edit", params: [], samples: (d) => d.map((ch) => ch.slice().reverse()) },
  { type: "invert", label: "Invert phase", group: "Edit", params: [], samples: (d) => map(d, (x) => -x) },
  { type: "mono", label: "Mono", group: "Edit", params: [],
    samples: (d) => { const sum = Float32Array.from(d[0]!, (_, i) => d.reduce((s, ch) => s + ch[i]!, 0) / d.length); return d.map(() => sum.slice()); } },
  { type: "swap", label: "Swap channels", group: "Edit", params: [], samples: (d) => d.length > 1 ? [d[1]!, d[0]!, ...d.slice(2)] : d },
  { type: "stutter", label: "Stutter", group: "Edit",
    params: [p("slice", "Slice", 0.02, 1, 0.125, { step: 0.005, unit: "s" }), p("repeats", "Repeats", 2, 8, 2, { step: 1 })],
    samples(d, v, rate) {
      const slice = Math.max(1, Math.round(v.slice! * rate));
      const block = slice * v.repeats!;
      return d.map((ch) => Float32Array.from(ch, (_, i) => ch[Math.floor(i / block) * block + (i % slice)] ?? 0));
    } },
  { type: "dcfix", label: "Remove DC offset", group: "Edit", params: [],
    samples: (d) => d.map((ch) => { const mean = ch.reduce((s, x) => s + x, 0) / (ch.length || 1); return ch.map((x) => x - mean); }) },
];

export const effectGroups = [...new Set(effectKinds.map((k) => k.group))];
export const kindOf = (type: string) => effectKinds.find((k) => k.type === type);
export const isSampleEffect = (k: EffectKind): k is SampleEffect => "samples" in k;
export const isSampleEffectType = (type: string) => { const kind = kindOf(type); return !!kind && isSampleEffect(kind); };

export function newEffect(type: string): Effect {
  const kind = kindOf(type)!;
  return { type, on: true, values: Object.fromEntries(kind.params.map((q) => [q.id, q.value])) };
}

export function parseEffects(value: unknown): Effect[] {
  try {
    const list = typeof value === "string" ? JSON.parse(value) : value;
    if (!Array.isArray(list)) return [];
    return list.filter((e) => e && typeof e.type === "string" && kindOf(e.type)).map((e) => ({
      type: e.type, on: e.on !== false, values: { ...newEffect(e.type).values, ...(typeof e.values === "object" ? e.values : {}) },
    }));
  } catch { return []; }
}

export function applySampleEffects(data: Channels, effects: Effect[], rate: number): Channels {
  let out = data;
  for (const e of effects) {
    const kind = kindOf(e.type);
    if (e.on && kind && isSampleEffect(kind)) out = kind.samples(out, e.values, rate);
  }
  return out;
}

// Chains the node effects between `input` and the returned node.
export function connectEffects(context: BaseAudioContext, input: AudioNode, effects: Effect[]): AudioNode {
  let last = input;
  for (const e of effects) {
    const kind = kindOf(e.type);
    if (!e.on || !kind || isSampleEffect(kind)) continue;
    const node = kind.build(context, e.values);
    last.connect(node.input);
    last = node.output;
  }
  return last;
}

export function effectsTail(effects: Effect[]) {
  return effects.reduce((sum, e) => {
    const kind = kindOf(e.type);
    return sum + (e.on && kind && !isSampleEffect(kind) && kind.tail ? kind.tail(e.values) : 0);
  }, 0);
}

export type WavFormat = 16 | 24 | 32;

export function encodeWav(audio: Pick<AudioBuffer, "sampleRate" | "numberOfChannels" | "length" | "getChannelData">, bits: WavFormat = 16) {
  const { sampleRate, numberOfChannels, length } = audio;
  const bytes = bits / 8;
  const stride = numberOfChannels * bytes;
  const size = length * stride;
  const data = new DataView(new ArrayBuffer(44 + size));
  const tag = (offset: number, text: string) => { for (let i = 0; i < text.length; i++) data.setUint8(offset + i, text.charCodeAt(i)); };
  tag(0, "RIFF");
  data.setUint32(4, 36 + size, true);
  tag(8, "WAVEfmt ");
  data.setUint32(16, 16, true);
  data.setUint16(20, bits === 32 ? 3 : 1, true);
  data.setUint16(22, numberOfChannels, true);
  data.setUint32(24, sampleRate, true);
  data.setUint32(28, sampleRate * stride, true);
  data.setUint16(32, stride, true);
  data.setUint16(34, bits, true);
  tag(36, "data");
  data.setUint32(40, size, true);
  const channels = Array.from({ length: numberOfChannels }, (_, c) => audio.getChannelData(c));
  for (let i = 0; i < length; i++) {
    for (let c = 0; c < numberOfChannels; c++) {
      const x = Math.max(-1, Math.min(1, channels[c]![i] ?? 0));
      const at = 44 + i * stride + c * bytes;
      if (bits === 32) data.setFloat32(at, x, true);
      else if (bits === 16) data.setInt16(at, Math.round(x * 32767), true);
      else {
        const v = Math.round(x * 8388607);
        data.setUint8(at, v & 255);
        data.setUint8(at + 1, (v >> 8) & 255);
        data.setUint8(at + 2, (v >> 16) & 255);
      }
    }
  }
  return new Blob([data], { type: "audio/wav" });
}
