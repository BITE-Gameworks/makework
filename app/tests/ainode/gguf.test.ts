import { describe, expect, it } from "vitest";
import { ggufInfo, ggufInfoFrom, kvCacheBytes } from "../../src/ainode/gguf";

// A GGUF header with the given metadata (u32, string and u32-array values) and a long tokenizer array after it.
function gguf(meta: Record<string, number | string | number[]>): Uint8Array {
  const parts: Buffer[] = [];
  const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
  const u64 = (n: number) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
  const str = (s: string) => Buffer.concat([u64(Buffer.byteLength(s)), Buffer.from(s)]);
  const entries = Object.entries(meta);
  parts.push(Buffer.from("GGUF"), u32(3), u64(0), u64(entries.length + 1));
  for (const [key, value] of entries) {
    parts.push(str(key));
    if (typeof value === "string") parts.push(u32(8), str(value));
    else if (Array.isArray(value)) parts.push(u32(9), u32(4), u64(value.length), ...value.map(u32));
    else parts.push(u32(4), u32(value));
  }
  parts.push(str("tokenizer.ggml.scores"), u32(9), u32(6), u64(100_000), Buffer.alloc(400_000));
  return new Uint8Array(Buffer.concat(parts));
}

const llama = {
  "general.architecture": "llama", "general.name": "Test", "llama.block_count": 32, "llama.context_length": 8192,
  "llama.embedding_length": 4096, "llama.attention.head_count": 32, "llama.attention.head_count_kv": 8,
};

describe("gguf", () => {
  it("reads a model's layout and its cache per token", () => {
    const info = ggufInfo(gguf(llama));
    expect(info).toMatchObject({ architecture: "llama", name: "Test", layers: 32, trainedContext: 8192, attentionLayers: 32, fullLayers: 32 });
    // 8 KV heads of 128, keys and values, f16, 32 layers.
    expect(kvCacheBytes(info, 1000)).toBe(8 * 256 * 2 * 32 * 1000);
  });

  it("counts layers without attention and sliding windows", () => {
    const mixed = ggufInfo(gguf({ ...llama, "llama.attention.head_count_kv": [8, 0, 8, 0] , "llama.block_count": 4 }));
    expect(mixed.attentionLayers).toBe(2);
    const windowed = ggufInfo(gguf({ ...llama, "llama.attention.sliding_window": 1024, "llama.block_count": 12 }));
    expect(windowed.fullLayers).toBe(2);
    expect(kvCacheBytes(windowed, 32768)).toBe(4096 * (2 * 32768 + 10 * 1024));
  });

  it("asks for more of the file until the description is read", async () => {
    const bytes = gguf(llama);
    const asked: number[] = [];
    const info = await ggufInfoFrom(async (start, end) => {
      asked.push(start);
      return bytes.subarray(start, Math.min(end + 1, start + 64));
    });
    expect(info.layers).toBe(32);
    expect(asked.length).toBeGreaterThan(1);
  });

  it("refuses other files", () => {
    expect(() => ggufInfo(new Uint8Array(32))).toThrow(/Not a GGUF/);
  });
});
