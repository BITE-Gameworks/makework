// What a GGUF model file says about itself, read from its start (docs/ai.md, Hardware): enough to tell how much memory
// a context length takes. Files on Hugging Face are read with range requests, so a 20 GB file costs a few MB.

export interface GgufInfo {
  architecture: string;
  name: string | null;
  layers: number;
  trainedContext: number | null;
  // Bytes of KV cache per token of context and attention layer (f16 cache).
  kvLayerBytes: number;
  attentionLayers: number;
  // Attention layers that keep the whole context; the others keep only `slidingWindow` tokens.
  fullLayers: number;
  slidingWindow: number | null;
  // Sampling settings its maker put in it (general.sampling.*, from its generation_config.json when converted).
  sampling?: { temperature?: number; topP?: number; topK?: number; minP?: number };
}

class NeedMore extends Error {}

const typeSizes: Record<number, number> = { 0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8 };

class Reader {
  private at = 0;
  private readonly view: DataView;
  constructor(private readonly bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  private need(n: number) {
    if (this.at + n > this.bytes.length) throw new NeedMore();
  }
  u32() {
    this.need(4);
    const v = this.view.getUint32(this.at, true);
    this.at += 4;
    return v;
  }
  u64() {
    this.need(8);
    const v = Number(this.view.getBigUint64(this.at, true));
    this.at += 8;
    return v;
  }
  string() {
    const n = this.u64();
    this.need(n);
    const v = new TextDecoder().decode(this.bytes.subarray(this.at, this.at + n));
    this.at += n;
    return v;
  }
  scalar(type: number): number | boolean | string {
    if (type === 8) return this.string();
    const size = typeSizes[type];
    if (!size) throw new Error(`Unknown GGUF value type ${type}.`);
    this.need(size);
    const v = this.view;
    const at = this.at;
    this.at += size;
    switch (type) {
      case 0: return v.getUint8(at);
      case 1: return v.getInt8(at);
      case 2: return v.getUint16(at, true);
      case 3: return v.getInt16(at, true);
      case 4: return v.getUint32(at, true);
      case 5: return v.getInt32(at, true);
      case 6: return v.getFloat32(at, true);
      case 7: return v.getUint8(at) !== 0;
      case 10: return Number(v.getBigUint64(at, true));
      case 11: return Number(v.getBigInt64(at, true));
      default: return v.getFloat64(at, true);
    }
  }
  // Long arrays (a tokenizer's vocabulary) are skipped, only their length kept.
  value(type: number): unknown {
    if (type !== 9) return this.scalar(type);
    const itemType = this.u32();
    const n = this.u64();
    if (itemType !== 8 && typeSizes[itemType] && n > 4096) {
      this.need(n * typeSizes[itemType]);
      this.at += n * typeSizes[itemType];
      return { length: n };
    }
    const items: unknown[] = [];
    for (let i = 0; i < n; i++) {
      const item = this.value(itemType);
      if (n <= 4096) items.push(item);
    }
    return n <= 4096 ? items : { length: n };
  }
}

// The metadata at the start of a GGUF file, or NeedMore when `bytes` stops before it is read. Stops at the tokenizer
// once the model's own keys are read: they come first, and a vocabulary can be megabytes.
function readMetadata(bytes: Uint8Array): Map<string, unknown> {
  const r = new Reader(bytes);
  if (r.u32() !== 0x46554747) throw new Error("Not a GGUF file.");
  const version = r.u32();
  if (version < 2) throw new Error(`GGUF version ${version} is too old.`);
  r.u64();
  const count = r.u64();
  const meta = new Map<string, unknown>();
  for (let i = 0; i < count; i++) {
    const key = r.string();
    const arch = meta.get("general.architecture");
    if (key.startsWith("tokenizer.") && arch && meta.has(`${arch}.block_count`)) return meta;
    meta.set(key, r.value(r.u32()));
  }
  return meta;
}

function embeddedSampling(meta: Map<string, unknown>): GgufInfo["sampling"] {
  const keys = { temperature: "temp", topP: "top_p", topK: "top_k", minP: "min_p" } as const;
  const found = Object.entries(keys).flatMap(([name, key]) => {
    const value = meta.get(`general.sampling.${key}`);
    return typeof value === "number" && Number.isFinite(value) ? [[name, value]] : [];
  });
  return found.length ? Object.fromEntries(found) : undefined;
}

function infoFrom(meta: Map<string, unknown>): GgufInfo {
  const arch = String(meta.get("general.architecture") ?? "");
  const num = (key: string) => {
    const v = meta.get(`${arch}.${key}`);
    return typeof v === "number" ? v : null;
  };
  const layers = num("block_count") ?? 0;
  const embedding = num("embedding_length") ?? 0;
  const headsValue = meta.get(`${arch}.attention.head_count`);
  const heads = typeof headsValue === "number" ? headsValue : Array.isArray(headsValue) ? Math.max(...headsValue as number[]) : 0;
  const keyLength = num("attention.key_length") ?? (heads ? embedding / heads : 0);
  const valueLength = num("attention.value_length") ?? keyLength;
  // Per layer when the model mixes layer kinds (0 for layers without attention).
  const kvValue = meta.get(`${arch}.attention.head_count_kv`);
  const kvHeads: number[] = Array.isArray(kvValue) ? kvValue as number[] : Array(layers).fill(typeof kvValue === "number" ? kvValue : heads);
  const perLayer = kvHeads.map((n) => n * (keyLength + valueLength) * 2);
  const attentionLayers = perLayer.filter((b) => b > 0).length;
  const slidingWindow = num("attention.sliding_window");
  // Models with a sliding window keep the whole context in about one layer of six (Gemma 3 and the like).
  const fullLayers = slidingWindow ? Math.max(1, Math.round(attentionLayers / 6)) : attentionLayers;
  return {
    architecture: arch,
    name: typeof meta.get("general.name") === "string" ? meta.get("general.name") as string : null,
    layers,
    trainedContext: num("context_length"),
    kvLayerBytes: attentionLayers ? perLayer.reduce((a, b) => a + b, 0) / attentionLayers : 0,
    attentionLayers,
    fullLayers,
    slidingWindow,
    sampling: embeddedSampling(meta),
  };
}

// The architecture a GGUF file names, from its start; null when it names none there.
export function ggufArchitecture(bytes: Uint8Array): string | null {
  try {
    const r = new Reader(bytes);
    if (r.u32() !== 0x46554747) return null;
    r.u32();
    r.u64();
    const count = r.u64();
    for (let i = 0; i < count; i++) {
      const key = r.string();
      const value = r.value(r.u32());
      if (key === "general.architecture") return String(value);
    }
  } catch (e) {
    if (!(e instanceof NeedMore)) throw e;
  }
  return null;
}

export function ggufInfo(bytes: Uint8Array): GgufInfo {
  return infoFrom(readMetadata(bytes));
}

// Reads a GGUF file's metadata through `range(start, end)`, a few MB at a time.
export async function ggufInfoFrom(range: (start: number, end: number) => Promise<Uint8Array>, maxBytes = 64 * 1024 * 1024): Promise<GgufInfo> {
  let bytes = new Uint8Array(0);
  let step = 2 * 1024 * 1024;
  while (bytes.length < maxBytes) {
    const more = await range(bytes.length, bytes.length + step - 1);
    if (!more.length) break;
    const joined = new Uint8Array(bytes.length + more.length);
    joined.set(bytes);
    joined.set(more, bytes.length);
    bytes = joined;
    try {
      const meta = readMetadata(bytes);
      if (meta.get("general.architecture") && meta.has(`${meta.get("general.architecture")}.block_count`)) return infoFrom(meta);
    } catch (e) {
      if (!(e instanceof NeedMore)) throw e;
    }
    step *= 2;
  }
  throw new Error("The model file's description is larger than expected.");
}

// Memory the KV cache takes for `context` tokens.
export function kvCacheBytes(info: GgufInfo, context: number): number {
  const windowed = info.attentionLayers - info.fullLayers;
  return info.kvLayerBytes * (info.fullLayers * context + windowed * Math.min(context, info.slidingWindow ?? context));
}
