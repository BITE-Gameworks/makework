// The WebM container around encoded video frames (video.ts).
import type { VideoFrameData } from "./video";

const u16 = (v: number) => [(v >> 8) & 255, v & 255];
const float64 = (v: number) => {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setFloat64(0, v);
  return out;
};
const unsigned = (v: number) => {
  const out: number[] = [];
  do {
    out.unshift(v % 256);
    v = Math.floor(v / 256);
  } while (v > 0);
  return Uint8Array.from(out);
};
const ascii = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const idBytes = (id: number) => unsigned(id);

// An element's size, always written in 8 bytes.
function sizeBytes(size: number): Uint8Array {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, (1n << 56n) | BigInt(size));
  return out;
}

const lengthOf = (parts: Uint8Array[]) => parts.reduce((n, p) => n + p.length, 0);
const element = (id: number, ...content: Uint8Array[]): Uint8Array[] => [idBytes(id), sizeBytes(lengthOf(content)), ...content];

// The file around frames already encoded; every cluster starts at a key frame, which is also where players can seek to.
export function webm(width: number, height: number, codec: "V_VP9" | "V_VP8", fps: number, frames: VideoFrameData[]): Blob {
  const at = (i: number) => Math.round((i * 1000) / fps);
  const header = element(0x1a45dfa3,
    ...element(0x4286, unsigned(1)), ...element(0x42f7, unsigned(1)), ...element(0x42f2, unsigned(4)), ...element(0x42f3, unsigned(8)),
    ...element(0x4282, ascii("webm")), ...element(0x4287, unsigned(2)), ...element(0x4285, unsigned(2)));
  const info = element(0x1549a966,
    ...element(0x2ad7b1, unsigned(1_000_000)), ...element(0x4489, float64((frames.length * 1000) / fps)),
    ...element(0x4d80, ascii("MakeWork")), ...element(0x5741, ascii("MakeWork")));
  const tracks = element(0x1654ae6b, ...element(0xae,
    ...element(0xd7, unsigned(1)), ...element(0x73c5, unsigned(1)), ...element(0x83, unsigned(1)), ...element(0x86, ascii(codec)),
    ...element(0x23e383, unsigned(Math.round(1e9 / fps))), ...element(0xe0, ...element(0xb0, unsigned(width)), ...element(0xba, unsigned(height)))));

  const clusters: Uint8Array[] = [];
  const cues: Uint8Array[] = [];
  let position = lengthOf(info) + lengthOf(tracks);
  for (let from = 0; from < frames.length;) {
    let to = from + 1;
    while (to < frames.length && !frames[to]!.key) to++;
    const blocks = frames.slice(from, to).flatMap((frame, i) =>
      element(0xa3, Uint8Array.from([0x81, ...u16(at(from + i) - at(from)), frame.key ? 0x80 : 0]), frame.data));
    const cluster = element(0x1f43b675, ...element(0xe7, unsigned(at(from))), ...blocks);
    cues.push(...element(0xbb, ...element(0xb3, unsigned(at(from))),
      ...element(0xb7, ...element(0xf7, unsigned(1)), ...element(0xf1, unsigned(position)))));
    clusters.push(...cluster);
    position += lengthOf(cluster);
    from = to;
  }
  const segment = element(0x18538067, ...info, ...tracks, ...clusters, ...element(0x1c53bb6b, ...cues));
  return new Blob([...header, ...segment] as BlobPart[], { type: "video/webm" });
}
