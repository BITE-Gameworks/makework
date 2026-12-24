import { describe, expect, it } from "vitest";
import { cutByField, distanceTo, subjectField } from "../../../../src/plugins/builtin/paint/shape";
import { scale2x } from "../../../../src/plugins/builtin/paint/resample";
import { transparentPlan } from "../../../../src/plugins/builtin/paint/transparent";
import type { Pixels } from "../../../../src/plugins/builtin/media/image/keyout";

// A red ring with a soft edge on a backdrop fading from light to darker green, with a little noise.
function ring(side: number): Pixels {
  const data = new Uint8ClampedArray(side * side * 4);
  let random = 7;
  for (let y = 0; y < side; y++)
    for (let x = 0; x < side; x++) {
      const d = Math.hypot(x - side / 2, y - side / 2);
      const outer = Math.min(1, Math.max(0, side * 0.35 - d + 0.5));
      const inner = Math.min(1, Math.max(0, side * 0.12 - d + 0.5));
      const cover = outer * (1 - inner);
      random = (random * 1103515245 + 12345) % 2147483648;
      const noise = (random % 7) - 3;
      const back = [40 + (x / side) * 40, 220 - (y / side) * 70, 60];
      [200, 30, 40].forEach((v, c) => (data[(y * side + x) * 4 + c] = v * cover + back[c]! * (1 - cover) + noise));
      data[(y * side + x) * 4 + 3] = 255;
    }
  return { data, width: side, height: side };
}
const at = (p: Pixels, x: number, y: number) => [...p.data.slice((y * p.width + x) * 4, (y * p.width + x) * 4 + 4)];

describe("cutting out by shape", () => {
  const cut = (options: { holes: boolean; grow?: number }) => {
    const p = ring(200);
    const field = subjectField(p, { tolerance: 12, smooth: 2, holes: options.holes });
    cutByField(p, field, 200, 200, 1, { grow: options.grow ?? 0, feather: 0 });
    return p;
  };
  const opaque = (p: Pixels) => p.data.filter((_, i) => i % 4 === 3).reduce((n, a) => n + (a > 127 ? 1 : 0), 0);

  it("takes a fading backdrop and leaves the subject whole", () => {
    const p = cut({ holes: false });
    for (const [x, y] of [[0, 0], [199, 0], [0, 199], [199, 199], [100, 20]] as const) expect(at(p, x, y)[3]).toBe(0);
    expect(at(p, 100, 55)[3]).toBe(255);
    expect(at(p, 100, 100)[3]).toBe(255);
    expect(at(cut({ holes: true }), 100, 100)[3]).toBe(0);
  });

  it("leaves no backdrop color along the edge", () => {
    const p = cut({ holes: true });
    let worst = 0;
    for (let i = 0; i < p.data.length; i += 4) if (p.data[i + 3]! > 20) worst = Math.max(worst, p.data[i + 1]!);
    expect(worst).toBeLessThan(60);
  });

  it("grows and shrinks the outline", () => {
    const [less, same, more] = [cut({ holes: false, grow: -3 }), cut({ holes: false }), cut({ holes: false, grow: 3 })].map(opaque);
    expect(Math.sqrt(same! / Math.PI)).toBeCloseTo(70, -0.5);
    expect(Math.sqrt(more! / Math.PI) - Math.sqrt(same! / Math.PI)).toBeCloseTo(3, 0);
    expect(Math.sqrt(same! / Math.PI) - Math.sqrt(less! / Math.PI)).toBeCloseTo(3, 0);
  });

  it("measures distances exactly", () => {
    const mask = new Uint8Array(25);
    mask[6] = 1;
    const d = distanceTo(mask, 5, 5);
    expect(d[6]).toBe(0);
    expect(d[24]).toBeCloseTo(Math.hypot(3, 3), 5);
  });
});

describe("Scale2x", () => {
  it("rounds a staircase without new colors", () => {
    const [k, w] = [[0, 0, 0, 255], [255, 255, 255, 255]];
    const src = Uint8ClampedArray.from([k, w, w, k, k, w, k, k, k].flat() as number[]);
    const out = new Uint8ClampedArray(36 * 4);
    scale2x(src, 3, 3, out);
    expect(new Set(new Uint32Array(out.buffer)).size).toBe(2);
    expect(out[(2 * 6 + 3) * 4]).toBe(255);
  });
});

describe("asking for a clear background", () => {
  it("asks a model that makes transparency for it, and others for a backdrop unlike the subject", () => {
    expect(transparentPlan("a duck", "qwen-image-21")).toMatchObject({ native: true });
    expect(transparentPlan("a duck", "sdxl").color).toBe("#00ff00");
    expect(transparentPlan("a green frog", "sdxl").color).toBe("#ff00ff");
    expect(transparentPlan("a frog on a pink lily", "sdxl").color).toBe("#0000ff");
    expect(transparentPlan("a duck", "qwen-image-21", "#ff8800")).toMatchObject({ native: false, color: "#ff8800" });
  });
});
