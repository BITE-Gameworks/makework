// The pixel work behind the paint tools that runs without a canvas.
import { describe, expect, it } from "vitest";
import { adjustPixels, neutral } from "../../../../src/plugins/builtin/media/image/adjust";
import { pulled } from "../../../../src/plugins/builtin/paint/brushes";
import { ditheredPixels } from "../../../../src/plugins/builtin/media/image/gradient";
import { healed } from "../../../../src/plugins/builtin/paint/heal";
import { growMask, traceMask } from "../../../../src/plugins/builtin/paint/selectMask";
import { applied, placements, symmetryCopies, wraps, type SymmetrySettings } from "../../../../src/plugins/builtin/paint/symmetry";
import { tonePixel, toned } from "../../../../src/plugins/builtin/paint/tone";
import { WarpField } from "../../../../src/plugins/builtin/paint/warp";

const mask = (...rows: string[]) => Uint8Array.from(rows.join(""), (c) => (c === "#" ? 1 : 0));
const shown = (m: Uint8Array, w: number) => Array.from({ length: m.length / w }, (_, y) => [...m.subarray(y * w, y * w + w)].map((v) => (v ? "#" : ".")).join(""));
const pixel = (data: Uint8ClampedArray, i: number) => [...data.subarray(i * 4, i * 4 + 4)];
const filled = (count: number, color: number[]) => Uint8ClampedArray.from({ length: count * 4 }, (_, i) => color[i % 4]!);

describe("selections as pixels", () => {
  it("are outlined along pixel edges, holes the other way around", () => {
    expect(traceMask(mask("....", ".##.", "...."), 4, 3)).toEqual([[{ x: 1, y: 1 }, { x: 3, y: 1 }, { x: 3, y: 2 }, { x: 1, y: 2 }]]);
    const loops = traceMask(mask("###", "#.#", "###"), 3, 3);
    const area = (points: { x: number; y: number }[]) => points.reduce((sum, p, i) => {
      const q = points[(i + 1) % points.length]!;
      return sum + (p.x * q.y - q.x * p.y) / 2;
    }, 0);
    expect(loops.map(area)).toEqual([9, -1]);
    expect(traceMask(mask("#.", ".#"), 2, 2)).toHaveLength(2);
  });

  it("grow and shrink by whole pixels, but not from the picture's edges", () => {
    expect(shown(growMask(mask(".....", ".....", "..#..", ".....", "....."), 5, 5, 1), 5)).toEqual([".....", "..#..", ".###.", "..#..", "....."]);
    expect(shown(growMask(mask("###..", "###..", "###.."), 5, 3, -1), 5)).toEqual(["##...", "##...", "##..."]);
  });
});

describe("symmetry and tiles", () => {
  const settings: SymmetrySettings = { on: true, mode: "across", count: 4, mirror: false, x: 0.5, y: 0.5 };
  const landing = (s: Partial<SymmetrySettings>) => symmetryCopies({ ...settings, ...s }, 10, 10, false)
    .map((m) => applied(m, { x: 7, y: 5 })).map((p) => [Math.round(p.x * 100) / 100, Math.round(p.y * 100) / 100]);

  it("mirror or turn a point around the center", () => {
    expect(landing({ on: false })).toEqual([[7, 5]]);
    expect(landing({})).toEqual([[7, 5], [3, 5]]);
    expect(landing({ mode: "radial" })).toEqual([[7, 5], [5, 7], [3, 5], [5, 3]]);
    expect(landing({ mode: "radial", mirror: true })).toHaveLength(8);
  });

  it("bring what leaves one side in on the other", () => {
    expect(wraps(2, 5, 10)).toEqual([0]);
    expect(wraps(8, 12, 10)).toEqual([-10, 0]);
    expect(wraps(-31, -29, 10)).toEqual([30, 40]);
    expect(placements([[1, 0, 0, 1, 0, 0]], { x0: 9, y0: 9, x1: 11, y1: 11 }, { w: 10, h: 10 })).toHaveLength(4);
  });
});

describe("color work", () => {
  it("adjusts colors and keeps transparency", () => {
    const red = filled(1, [200, 0, 0, 90]);
    adjustPixels(red, { kind: "hue", ...neutral.hue, hue: 120 });
    expect(pixel(red, 0)).toEqual([0, 200, 0, 90]);
    const gray = filled(1, [100, 100, 100, 255]);
    adjustPixels(gray, { kind: "levels", black: 50, white: 150, gamma: 1 });
    expect(pixel(gray, 0)).toEqual([128, 128, 128, 255]);
    adjustPixels(gray, { kind: "map", shadows: "#000000", highlights: "#ff0000", amount: 1 });
    expect(pixel(gray, 0)).toEqual([128, 0, 0, 255]);
  });

  it("dithers a gradient between its two colors only", () => {
    const data = ditheredPixels({ kind: "linear", from: "#ff0000", to: null, dither: true }, { x: 0, y: 0 }, { x: 16, y: 0 }, { x: 0, y: 0, w: 16, h: 8 });
    const painted = (x0: number, x1: number) => Array.from({ length: 8 }, (_, y) => y).flatMap((y) =>
      Array.from({ length: x1 - x0 }, (_, x) => data[(y * 16 + x0 + x) * 4 + 3]!)).filter((a) => a === 255).length;
    expect(new Set(Array.from({ length: 128 }, (_, i) => data[i * 4 + 3]))).toEqual(new Set([0, 255]));
    expect(painted(0, 4)).toBeGreaterThan(painted(6, 10));
    expect(painted(6, 10)).toBeGreaterThan(painted(12, 16));
  });

  it("heals with the copied texture in the surrounding color", () => {
    const [w, h] = [9, 9];
    const picture = filled(w * h, [200, 100, 50, 255]);
    const copy = filled(w * h, [60, 60, 60, 255]);
    copy.set([90, 90, 90, 255], 40 * 4);
    const amount = new Uint8Array(w * h);
    for (let y = 3; y < 6; y++) for (let x = 3; x < 6; x++) amount[y * w + x] = 255;
    const out = healed(picture, copy, amount, w, h);
    expect(pixel(out, 0)).toEqual([200, 100, 50, 255]);
    expect(pixel(out, 30)).toEqual([200, 100, 50, 255]);
    expect(pixel(out, 40)).toEqual([230, 130, 80, 255]);
  });
});

describe("warping and steadying", () => {
  it("pushes pixels along and leaves those outside the brush", () => {
    const [w, h] = [21, 21];
    const source = new Uint8ClampedArray(w * h * 4);
    source.set([255, 255, 255, 255], (10 * w + 10) * 4);
    source.set([255, 0, 0, 255], 0);
    const field = new WarpField(w, h);
    for (let x = 1; x <= 3; x++) field.step("push", { x: 10.5 + x, y: 10.5 }, 8, 1, { x: 1, y: 0 });
    const out = field.draw(source, { x: 0, y: 0, w, h }, false);
    expect(pixel(out, 0)).toEqual([255, 0, 0, 255]);
    expect(out[(10 * w + 10) * 4 + 3]).toBe(0);
    expect([12, 13].some((x) => out[(10 * w + x) * 4 + 3] === 255)).toBe(true);
  });

  it("pulls the brush only once its string is tight", () => {
    const at = { x: 0, y: 0 };
    expect(pulled(at, { x: 3, y: 0 }, 5)).toBe(at);
    expect(pulled(at, { x: 8, y: 0 }, 5)).toEqual({ x: 3, y: 0 });
  });
});

describe("dodge and burn", () => {
  it("change their range most, and leave black and white of the midtones alone", () => {
    expect(toned(0, "dodge", "midtones", 1)).toBe(0);
    expect(toned(1, "burn", "midtones", 1)).toBe(1);
    const change = (v: number, range: "shadows" | "highlights") => toned(v, "dodge", range, 0.5) - v;
    expect(change(0.1, "shadows")).toBeGreaterThan(change(0.8, "shadows"));
    expect(change(0.8, "highlights")).toBeGreaterThan(change(0.1, "highlights"));
  });

  it("keep a color's hue, or its channels apart", () => {
    const burned = filled(1, [200, 100, 50, 255]);
    tonePixel(burned, 0, "burn", "midtones", 0.5, true);
    expect(burned[0]!).toBeLessThan(200);
    expect(burned[0]! / burned[2]!).toBeCloseTo(4, 0);
    const stronger = filled(1, [200, 100, 50, 255]);
    tonePixel(stronger, 0, "burn", "midtones", 0.5, false);
    expect(stronger[0]! / stronger[2]!).toBeGreaterThan(5);
    const bright = filled(1, [255, 40, 40, 255]);
    tonePixel(bright, 0, "dodge", "midtones", 1, true);
    expect(pixel(bright, 0)[0]).toBe(255);
    expect(bright[1]!).toBeGreaterThan(40);
  });
});
