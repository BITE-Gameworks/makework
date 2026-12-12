import { describe, expect, it } from "vitest";
import { mp4 } from "../../../../src/plugins/builtin/canvas/mp4";

describe("mp4", () => {
  it("points at the frames from its header", async () => {
    const frames = [{ data: Uint8Array.from([1, 2, 3]), key: true }, { data: Uint8Array.from([4, 5]), key: false }];
    const bytes = new Uint8Array(await mp4(64, 32, 12, frames, Uint8Array.from([1, 100, 0, 40])).arrayBuffer());
    const view = new DataView(bytes.buffer);
    const text = new TextDecoder("latin1").decode(bytes);
    const boxes: string[] = [];
    for (let at = 0; at < bytes.length; at += view.getUint32(at)) boxes.push(text.slice(at + 4, at + 8));
    expect(boxes).toEqual(["ftyp", "moov", "mdat"]);
    const dataAt = view.getUint32(text.indexOf("stco") + 12);
    expect([...bytes.slice(dataAt)]).toEqual([1, 2, 3, 4, 5]);
  });
});
