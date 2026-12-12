// The MP4 container around encoded H.264 video frames (video.ts). What players need to know comes first in the file, so
// it also plays while it loads.
import type { VideoFrameData } from "./video";

const be = (v: number, bytes: number) => Array.from({ length: bytes }, (_, i) => Math.floor(v / 256 ** (bytes - 1 - i)) & 255);
const u16 = (v: number) => be(v, 2);
const u32 = (v: number) => be(v, 4);
const text = (s: string) => Array.from(s, (c) => c.charCodeAt(0));
const zeros = (n: number) => new Array<number>(n).fill(0);
const box = (type: string, ...content: number[][]): number[] => {
  const body = content.flat();
  return [...u32(body.length + 8), ...text(type), ...body];
};
// A box with a version and flags.
const full = (type: string, flags: number, ...content: number[][]) => box(type, u32(flags), ...content);

const unturned = [0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000].flatMap(u32);

// The numbers of the color standards a video can be in (ITU-T H.273).
const primaries: Record<string, number> = { bt709: 1, bt470bg: 5, smpte170m: 6, bt2020: 9, smpte432: 12 };
const transfers: Record<string, number> = { bt709: 1, smpte170m: 6, linear: 8, "iec61966-2-1": 13, pq: 16, hlg: 18 };
const matrices: Record<string, number> = { rgb: 0, bt709: 1, bt470bg: 5, smpte170m: 6, "bt2020-ncl": 9 };

// `setup`: the decoder's settings the encoder gave with the first frame (an avcC box's content).
export function mp4(width: number, height: number, fps: number, frames: VideoFrameData[], setup: Uint8Array, color?: VideoColorSpaceInit | null): Blob {
  const scale = Math.round(fps * 1000);
  const each = 1000;
  const length = frames.length * each;
  const colr = color ? box("colr", text("nclx"), u16(primaries[color.primaries ?? ""] ?? 2), u16(transfers[color.transfer ?? ""] ?? 2),
    u16(matrices[color.matrix ?? ""] ?? 2), [color.fullRange ? 0x80 : 0]) : [];
  const avc1 = box("avc1", zeros(6), u16(1), zeros(16), u16(width), u16(height), u32(0x480000), u32(0x480000), u32(0), u16(1), zeros(32), u16(24),
    u16(0xffff), box("avcC", Array.from(setup)), colr);
  const keys = frames.flatMap((f, i) => (f.key ? [i + 1] : []));
  const movie = (dataAt: number) => box("moov",
    full("mvhd", 0, u32(0), u32(0), u32(scale), u32(length), u32(0x10000), u16(0x100), zeros(10), unturned, zeros(24), u32(2)),
    box("trak",
      full("tkhd", 3, u32(0), u32(0), u32(1), u32(0), u32(length), zeros(8), zeros(8), unturned, u32(width * 0x10000), u32(height * 0x10000)),
      box("mdia",
        full("mdhd", 0, u32(0), u32(0), u32(scale), u32(length), u16(0x55c4), u16(0)),
        full("hdlr", 0, u32(0), text("vide"), zeros(12), text("MakeWork"), [0]),
        box("minf",
          full("vmhd", 1, zeros(8)),
          box("dinf", full("dref", 0, u32(1), full("url ", 1))),
          box("stbl",
            full("stsd", 0, u32(1), avc1),
            full("stts", 0, u32(1), u32(frames.length), u32(each)),
            full("stss", 0, u32(keys.length), ...keys.map(u32)),
            full("stsc", 0, u32(1), u32(1), u32(frames.length), u32(1)),
            full("stsz", 0, u32(0), u32(frames.length), ...frames.map((f) => u32(f.data.length))),
            full("stco", 0, u32(1), u32(dataAt)))))));
  const start = box("ftyp", text("isom"), u32(0x200), text("isomiso2avc1mp41"));
  const dataAt = start.length + movie(0).length + 8;
  const size = frames.reduce((n, f) => n + f.data.length, 8);
  return new Blob([Uint8Array.from([...start, ...movie(dataAt), ...u32(size), ...text("mdat")]), ...frames.map((f) => f.data)] as BlobPart[], { type: "video/mp4" });
}
