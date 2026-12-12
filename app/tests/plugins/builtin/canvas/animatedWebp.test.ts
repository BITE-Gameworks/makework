import { describe, expect, it } from "vitest";
import { animatedWebp, imageChunks } from "../../../../src/plugins/builtin/canvas/animatedWebp";

const ascii = (bytes: Uint8Array, at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
const u32 = (bytes: Uint8Array, at: number) => bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16) | (bytes[at + 3] << 24);

// A still WebP as a browser makes one with transparency: VP8X, ALPH, VP8.
function still(): Uint8Array {
  const chunk = (id: string, size: number) => [...id].map((c) => c.charCodeAt(0)).concat([size, 0, 0, 0], Array(size + (size & 1)).fill(7));
  const body = [..."WEBP"].map((c) => c.charCodeAt(0)).concat(chunk("VP8X", 10), chunk("ALPH", 3), chunk("VP8 ", 6));
  return Uint8Array.from([..."RIFF"].map((c) => c.charCodeAt(0)).concat([body.length, 0, 0, 0], body));
}

describe("animated WebP", () => {
  it("keeps a still's image chunks and drops its header", () => {
    const data = imageChunks(still());
    expect(ascii(data, 0)).toBe("ALPH");
    expect(ascii(data, 12)).toBe("VP8 ");
    expect(data.length).toBe(12 + 14);
    expect(() => imageChunks(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0, 0, 0, 0]))).toThrow(/WebP/);
  });

  it("puts frames into one looping animated file", async () => {
    const frame = imageChunks(still());
    const file = new Uint8Array(await animatedWebp(20, 10, [frame, frame], 83, true).arrayBuffer());
    expect(ascii(file, 0)).toBe("RIFF");
    expect(u32(file, 4)).toBe(file.length - 8);
    expect(ascii(file, 8)).toBe("WEBP");
    expect(ascii(file, 12)).toBe("VP8X");
    expect(file[20] & 0x02).toBe(2);
    expect(file[24] | (file[25] << 8) | (file[26] << 16)).toBe(19);
    expect(ascii(file, 30)).toBe("ANIM");
    expect(file[42] | (file[43] << 8)).toBe(0);
    expect(ascii(file, 44)).toBe("ANMF");
    expect(u32(file, 48)).toBe(16 + frame.length);
    expect(file[52 + 12] | (file[52 + 13] << 8)).toBe(83);
    expect(ascii(file, 52 + 16)).toBe("ALPH");
  });
});
