import { describe, expect, it } from "vitest";
import { regionSegmenter, regionsFrom } from "../../../../src/plugins/builtin/canvas/regions";

describe("regions without AI", () => {
  it("follow colors up to the edge rather than the nearest seed", () => {
    // Blue for 14 pixels, then yellow; the seeds at 2 and 18.
    const rgba = Uint8ClampedArray.from(Array.from({ length: 20 }, (_, x) => (x < 14 ? [20, 40, 200, 255] : [240, 220, 30, 255])).flat());
    const seeds = new Int16Array(20).fill(-1);
    seeds[2] = 0;
    seeds[18] = 1;
    const { labels } = regionsFrom(rgba, 20, 1, seeds);
    expect([...labels]).toEqual(Array.from({ length: 20 }, (_, x) => (x < 14 ? 0 : 1)));
  });

  it("stop at clear pixels when asked", () => {
    const rgba = Uint8ClampedArray.from([9, 9, 9, 255, 0, 0, 0, 0, 9, 9, 9, 255]);
    expect([...regionsFrom(rgba, 3, 1, Int16Array.from([4, -1, -1]), true).labels]).toEqual([4, -1, -1]);
  });

  it("find the object clicked", async () => {
    const rgba = new Uint8ClampedArray(1024 * 1024 * 4).fill(255);
    for (let y = 300; y < 700; y++) for (let x = 200; x < 600; x++) rgba.set([200, 40, 40, 255], (y * 1024 + x) * 4);
    const s = regionSegmenter();
    const mask = await s.mask(await s.look(rgba), { points: [{ x: 250, y: 650, include: true }] });
    expect(mask[(400 / 4) * 256 + 500 / 4]).toBe(255);
    expect(mask[(200 / 4) * 256 + 400 / 4]).toBe(0);
    expect(mask[(500 / 4) * 256 + 800 / 4]).toBe(0);
  });
});
