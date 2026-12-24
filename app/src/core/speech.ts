// Whisper (MIT and Apache-2.0), which writes down what is said in a recording and when (docs/ai.md, Speech to text). It
// runs on this device through ONNX Runtime, a window of 30 seconds at a time: the encoder listens to one, then the
// decoder writes it word by word with the times each sentence starts and ends.
import type * as Ort from "onnxruntime-web";
import { ortWasm, sizeOf, type SamFile } from "./segment";

export const speechRate = 16_000;
export type SpeechVariant = "gpu16" | "gpu32" | "cpu";
export const onGraphicsCard = (variant: SpeechVariant) => variant !== "cpu";
export interface SpeechPart { start: number; end: number; text: string }
export interface SpeechBytes { encoder: Uint8Array; decoder: Uint8Array; vocab: Uint8Array }

interface SpeechModelFiles { label: string; mels: number; layers: number; heads: number; encoder: SamFile; decoder: SamFile; vocab: SamFile }
const from = (base: string) => (name: string, sha256: string, size: number): SamFile => ({ name: name.split("/").at(-1)!, url: `${base}/${name}`, sha256, size });
const turbo = from("https://huggingface.co/onnx-community/whisper-large-v3-turbo/resolve/360ebcde2559d60bb474678be3c1de9ef347d01a");
const small = from("https://huggingface.co/onnx-community/whisper-small/resolve/36050c46d777d46dc4b5f43f6d90574fc38f8732");

const large = {
  label: "Whisper large v3 turbo", mels: 128, layers: 4, heads: 20,
  vocab: turbo("vocab.json", "e2aa043ef015641d363d8288e7c241c85e36a5c761fb303598e0710233344387", 1_036_558),
};

// The large model for graphics cards, in 16 or 32 bits as the card computes, and a small one for processors.
export const speechModels: Record<SpeechVariant, SpeechModelFiles> = {
  gpu16: {
    ...large,
    encoder: turbo("onnx/encoder_model_q4f16.onnx", "aafd3383f1aa372db0825a885730ebbbae7e34871ec0460428663c69641a63d0", 369_974_078),
    decoder: turbo("onnx/decoder_model_merged_q4f16.onnx", "45981cdd958a4c8e1447839850d2e6e27e30974ccbe31b4a1e5ebe9ad8965a5f", 193_505_017),
  },
  gpu32: {
    ...large,
    encoder: turbo("onnx/encoder_model_q4.onnx", "7e64b20dd7b556cb7a2c1c65d9fbf31af985323c006f993d2a9dd10083547d78", 424_942_775),
    decoder: turbo("onnx/decoder_model_merged_q4.onnx", "8b933ac24074a24a1635084d06a4ed37e387ef22d980f184a5fc27418e9ceeb8", 334_147_222),
  },
  cpu: {
    label: "Whisper small", mels: 80, layers: 12, heads: 12,
    encoder: small("onnx/encoder_model_quantized.onnx", "a43a83f3c5361cd591cfa7c36f14b43cf7cb22f47a415cc14a8d557be800fa92", 92_326_160),
    decoder: small("onnx/decoder_model_merged_quantized.onnx", "ec07c3cbb64172c39791e26ee870a65ac22b458c36722bfe2776b3dbf741e0c9", 156_750_845),
    vocab: small("vocab.json", "50d6a919f0a0601d56a04eb583c780d18553aa388254ba3158eb6a00f13e2c1a", 1_036_584),
  },
};
export const speechFiles = (variant: SpeechVariant) => {
  const { encoder, decoder, vocab } = speechModels[variant];
  return [onGraphicsCard(variant) ? ortWasm.webgpu : ortWasm.cpu, encoder, decoder, vocab];
};
export const speechSize = (variant: SpeechVariant) => sizeOf(speechFiles(variant));

// In the order of the model's language tokens.
export const speechLanguages = ("en zh de es ru ko fr ja pt tr pl ca nl ar sv it id hi fi vi he uk el ms cs ro da hu ta no th ur hr bg lt la mi ml cy sk te fa lv bn sr az sl kn et mk "
  + "br eu is hy ne mn bs kk sq sw gl mr pa si km sn yo so af oc ka be tg sd gu am yi lo uz fo ht ps tk nn mt sa lb my bo tl mg as tt haw ln ha ba jw su yue").split(" ");

const windowSeconds = 30;
const windowSamples = windowSeconds * speechRate;
const fftSize = 400;
const hop = 160;
const frames = windowSamples / hop;
const bins = fftSize / 2 + 1;

// Triangles over the frequencies, evenly spaced as they are heard: straight up to 1 kHz, logarithmic above.
function melFilters(count: number): Float32Array[] {
  const step = Math.log(6.4) / 27;
  const toMel = (hz: number) => (hz < 1000 ? (hz * 3) / 200 : 15 + Math.log(hz / 1000) / step);
  const toHz = (mel: number) => (mel < 15 ? (mel * 200) / 3 : 1000 * Math.exp((mel - 15) * step));
  const top = toMel(speechRate / 2);
  const edges = Array.from({ length: count + 2 }, (_, i) => toHz((top * i) / (count + 1)));
  return Array.from({ length: count }, (_, m) => {
    const [low, middle, high] = [edges[m]!, edges[m + 1]!, edges[m + 2]!];
    return Float32Array.from({ length: bins }, (_, k) => {
      const hz = (k * speechRate) / fftSize;
      return Math.max(0, Math.min((hz - low) / (middle - low), (high - hz) / (high - middle))) * (2 / (high - low));
    });
  });
}

const filtersOf = new Map<number, Float32Array[]>();
const hann = Float32Array.from({ length: fftSize }, (_, n) => 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / fftSize));
const cosines = Float32Array.from({ length: fftSize }, (_, n) => Math.cos((2 * Math.PI * n) / fftSize));

// The spectrogram the encoder listens to: 30 seconds of mono sound at 16 kHz, silent past its end.
export function speechFeatures(sound: Float32Array, mels: number): Float32Array {
  if (!filtersOf.has(mels)) filtersOf.set(mels, melFilters(mels));
  const filters = filtersOf.get(mels)!;
  const out = new Float32Array(mels * frames);
  const half = fftSize / 2;
  const [even, odd] = [new Float32Array(half + 1), new Float32Array(half + 1)];
  const power = new Float32Array(bins);
  // Mirrored at both ends.
  const at = (i: number) => sound[i < 0 ? -i : i >= windowSamples ? 2 * windowSamples - 2 - i : i] ?? 0;
  let loudest = -Infinity;
  for (let frame = 0; frame < frames; frame++) {
    const start = frame * hop - half;
    let silent = true;
    for (let n = 0; n <= half; n++) {
      const a = at(start + n) * hann[n]!;
      const b = n && n < half ? at(start + fftSize - n) * hann[fftSize - n]! : 0;
      even[n] = a + b;
      odd[n] = a - b;
      if (a || b) silent = false;
    }
    if (silent) power.fill(0);
    else for (let k = 0; k < bins; k++) {
      let re = 0, im = 0;
      for (let n = 0, turn = 0; n <= half; n++, turn = (turn + k) % fftSize) {
        re += even[n]! * cosines[turn]!;
        im += odd[n]! * cosines[(turn + fftSize - fftSize / 4) % fftSize]!;
      }
      power[k] = re * re + im * im;
    }
    for (let m = 0; m < mels; m++) {
      const filter = filters[m]!;
      let sum = 0;
      for (let k = 0; k < bins; k++) sum += filter[k]! * power[k]!;
      const level = Math.log10(Math.max(1e-10, sum));
      out[m * frames + frame] = level;
      if (level > loudest) loudest = level;
    }
  }
  for (let i = 0; i < out.length; i++) out[i] = (Math.max(out[i]!, loudest - 8) + 4) / 4;
  return out;
}

// The tokens that aren't text. Models with one more language have the later ones moved by one.
export function speechTokens(size: number) {
  const languages = size - 51_766;
  const first = 50_259;
  const after = first + languages;
  return { end: 50_257, start: 50_258, first, languages, transcribe: after + 1, noSpeech: after + 4, noTimes: after + 5, times: after + 6 };
}
type Tokens = ReturnType<typeof speechTokens>;
const secondsPerTime = 0.02;

// Tokens stand for bytes, which the vocabulary writes as printable letters.
function byteLetters(): Map<string, number> {
  const plain = [...Array(256).keys()].filter((b) => (b >= 33 && b <= 126) || (b >= 161 && b <= 172) || b >= 174);
  const known = new Set(plain);
  const others = [...Array(256).keys()].filter((b) => !known.has(b));
  return new Map([...plain.map((b) => [String.fromCharCode(b), b] as const), ...others.map((b, i) => [String.fromCharCode(256 + i), b] as const)]);
}

export function textReader(vocab: Record<string, number>): (tokens: readonly number[]) => string {
  const letters = byteLetters();
  const words = new Map(Object.entries(vocab).map(([word, id]) => [id, word]));
  return (tokens) => new TextDecoder().decode(Uint8Array.from(tokens.flatMap((t) => [...(words.get(t) ?? "")].map((letter) => letters.get(letter) ?? 32))));
}

// Rules out what may not come next, so times come in pairs, never go back, and one starts the window; in place.
export function ruleOut(logits: Float32Array, written: readonly number[], tokens: Tokens): void {
  const { end, times, noTimes } = tokens;
  for (let t = end + 1; t <= noTimes; t++) logits[t] = -Infinity;
  const isTime = (t: number | undefined) => t !== undefined && t >= times;
  const last = written.at(-1);
  if (!written.length) {
    logits.fill(-Infinity, 0, times);
    // It starts in the window's first second.
    logits.fill(-Infinity, times + 1 / secondsPerTime + 1);
    return;
  }
  if (isTime(last)) {
    // After a pair comes text; after a sentence's end comes the next one's start, or the end.
    if (written.length < 2 || isTime(written.at(-2))) logits.fill(-Infinity, times);
    else logits.fill(-Infinity, 0, end);
  }
  const latest = written.findLast(isTime);
  if (latest !== undefined) logits.fill(-Infinity, times, isTime(last) && !isTime(written.at(-2)) ? latest : latest + 1);
  // A time is written when all times together are likelier than any one word.
  let best = -Infinity;
  for (let t = 0; t < times; t++) if (logits[t]! > best) best = logits[t]!;
  let sum = 0;
  for (let t = times; t < logits.length; t++) sum += Math.exp(logits[t]! - best);
  if (sum > 1) logits.fill(-Infinity, 0, times);
}

// The sentences of a window with their times, and where the next window starts: after the last whole sentence.
export function readWindow(written: readonly number[], tokens: Tokens, read: (tokens: readonly number[]) => string, length: number): { parts: SpeechPart[]; next: number } {
  const parts: SpeechPart[] = [];
  const time = (t: number) => Math.min(length, (t - tokens.times) * secondsPerTime);
  let start: number | null = null;
  let text: number[] = [];
  let complete = 0;
  const add = (end: number) => {
    const words = read(text).trim();
    if (words && start !== null && end > start) parts.push({ start, end, text: words });
    text = [];
  };
  for (const t of written) {
    if (t < tokens.times) text.push(t);
    else if (text.length) {
      add(time(t));
      start = null;
      complete = time(t);
    } else start = time(t);
  }
  // Cut off by the window's end: heard again from its start, unless nothing whole came before it.
  if (start !== null && length >= windowSeconds && complete > 0) return { parts, next: complete };
  if (text.length) add(length);
  return { parts, next: length };
}

// Whether the same words come over and over, as the model does when it hears nothing it knows.
export function repeats(written: readonly number[], times = 4): boolean {
  for (let size = 1; size * times <= written.length && size <= 40; size++) {
    const from = written.length - size * times;
    if (size * times >= 12 && written.slice(from + size).every((t, i) => t === written[from + i])) return true;
  }
  return false;
}

type Cache = Record<string, Ort.Tensor>;
const longest = 224;

export class SpeechModel {
  private constructor(private readonly ort: typeof Ort, private readonly encoder: Ort.InferenceSession, private readonly decoder: Ort.InferenceSession,
    private readonly read: (tokens: readonly number[]) => string, private readonly files: SpeechModelFiles) {}

  static async load(ort: typeof Ort, variant: SpeechVariant, bytes: SpeechBytes): Promise<SpeechModel> {
    const files = speechModels[variant];
    const gpu = onGraphicsCard(variant);
    const cached = Object.fromEntries(Array.from({ length: files.layers }, (_, i) => ["decoder.key", "decoder.value", "encoder.key", "encoder.value"].map((k) => [`present.${i}.${k}`, "gpu-buffer" as const])).flat());
    const executionProviders = gpu ? ["webgpu"] : ["wasm"];
    const encoder = await ort.InferenceSession.create(bytes.encoder, { executionProviders, ...(gpu && { preferredOutputLocation: "gpu-buffer" as const }) });
    const decoder = await ort.InferenceSession.create(bytes.decoder, { executionProviders, ...(gpu && { preferredOutputLocation: { logits: "cpu" as const, ...cached } }) });
    return new SpeechModel(ort, encoder, decoder, textReader(JSON.parse(new TextDecoder().decode(bytes.vocab)) as Record<string, number>), files);
  }

  // `sound`: mono at 16 kHz. `language`: one of speechLanguages, or heard from the first window with speech.
  async transcribe(sound: Float32Array, options: { language?: string; onProgress?(share: number): void; signal?: AbortSignal } = {}): Promise<{ parts: SpeechPart[]; language: string }> {
    const parts: SpeechPart[] = [];
    let language = options.language ?? "";
    const total = sound.length / speechRate;
    for (let from = 0; total - from > 0.1;) {
      options.signal?.throwIfAborted();
      const piece = sound.subarray(Math.round(from * speechRate), Math.round(from * speechRate) + windowSamples);
      const length = piece.length / speechRate;
      let next = length;
      if (piece.some((v) => Math.abs(v) > 0.003)) {
        const heard = await this.window(piece, language);
        if (heard) {
          language ||= heard.language;
          const found = readWindow(heard.written, heard.tokens, this.read, length);
          parts.push(...found.parts.map((p) => ({ ...p, start: p.start + from, end: p.end + from })));
          next = found.next;
        }
      }
      from += Math.max(1, next);
      options.onProgress?.(Math.min(1, from / total));
    }
    return { parts, language };
  }

  // What the decoder writes for a window, null when it hears no speech.
  private async window(piece: Float32Array, wanted: string): Promise<{ written: number[]; tokens: Tokens; language: string } | null> {
    const { mels } = this.files;
    const encoded = await this.encoder.run({ input_features: this.floats(this.encoder, "input_features", speechFeatures(piece, mels), [1, mels, frames]) });
    const hidden = encoded.last_hidden_state!;
    let cache = this.empty();
    const step = async (ids: number[], first: boolean) => {
      const out = await this.decoder.run({
        input_ids: new this.ort.Tensor("int64", BigInt64Array.from(ids, BigInt), [1, ids.length]), encoder_hidden_states: hidden,
        use_cache_branch: new this.ort.Tensor("bool", [!first], [1]), ...cache,
      });
      const next: Cache = {};
      for (const [name, tensor] of Object.entries(cache)) {
        const present = out[name.replace("past_key_values", "present")]!;
        // What it keeps of the sound is only given by the first step.
        const keep = !first && name.includes(".encoder.");
        next[name] = keep ? tensor : present;
        (keep ? present : tensor).dispose();
      }
      cache = next;
      const { data, dims } = out.logits!;
      const [, length, size] = dims as [number, number, number];
      return { at: (i: number) => Float32Array.from((data as Float32Array).subarray(i * size, (i + 1) * size)), length, size };
    };
    try {
      let language = wanted;
      if (!language) {
        const heard = await step([50_258], true);
        const { first, languages } = speechTokens(heard.size);
        const logits = heard.at(0);
        let best = 0;
        for (let i = 1; i < languages; i++) if (logits[first + i]! > logits[first + best]!) best = i;
        language = speechLanguages[best]!;
        for (const tensor of Object.values(cache)) tensor.dispose();
        cache = this.empty();
      }
      const place = speechTokens(this.files.mels === 128 ? 51_866 : 51_865);
      let out = await step([place.start, place.first + Math.max(0, speechLanguages.indexOf(language)), place.transcribe], true);
      const silence = likelihood(out.at(0), place.noSpeech);
      const written: number[] = [];
      let sure = 0;
      while (written.length < longest) {
        const logits = out.at(out.length - 1);
        if (!written.length) logits[place.end] = -Infinity;
        ruleOut(logits, written, place);
        let best = 0;
        for (let t = 1; t < logits.length; t++) if (logits[t]! > logits[best]!) best = t;
        sure += Math.log(likelihood(logits, best));
        if (best === place.end) break;
        written.push(best);
        if (repeats(written)) return null;
        out = await step([best], false);
      }
      if (silence > 0.6 && sure / (written.length + 1) < -1) return null;
      return { written, tokens: place, language };
    } finally {
      for (const tensor of Object.values(cache)) tensor.dispose();
      hidden.dispose();
    }
  }

  private empty(): Cache {
    const { layers, heads } = this.files;
    return Object.fromEntries(Array.from({ length: layers }, (_, i) => ["decoder.key", "decoder.value", "encoder.key", "encoder.value"]
      .map((k) => [`past_key_values.${i}.${k}`, this.floats(this.decoder, `past_key_values.${i}.${k}`, new Float32Array(0), [1, heads, 0, 64])] as const)).flat());
  }

  // In the format the model's input takes.
  private floats(session: Ort.InferenceSession, input: string, values: Float32Array, dims: number[]): Ort.Tensor {
    const about = session.inputMetadata.find((i) => i.name === input);
    return about?.isTensor && about.type === "float16" ? new this.ort.Tensor("float16", new Float16Array(values) as never, dims) : new this.ort.Tensor("float32", values, dims);
  }
}

function likelihood(logits: Float32Array, token: number): number {
  let top = -Infinity;
  for (const v of logits) if (v > top) top = v;
  let sum = 0;
  for (const v of logits) sum += Math.exp(v - top);
  return Math.exp(logits[token]! - top) / sum;
}
