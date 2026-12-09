import { describe, expect, it } from "vitest";
import { animationFrames, atlasLayout, packAtlas, playOrder, type Size } from "../../../../src/plugins/builtin/design/atlas";
import { compose, identity, localTransform, newAtlas, toNode, type DesignNode } from "../../../../src/plugins/builtin/design/model";

const overlapping = (a: { x: number; y: number; width: number; height: number }, b: typeof a) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

function source(nodes: DesignNode[]) {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const node = (id: number) => byId.get(id);
  const world = (id: number): ReturnType<typeof localTransform> => {
    const n = byId.get(id)!;
    return compose(n.parentId === null ? identity : world(n.parentId), localTransform(n));
  };
  return { node, world };
}

describe("atlas packing", () => {
  const sizes: Size[] = [
    { id: 1, width: 64, height: 32 }, { id: 2, width: 20, height: 50 }, { id: 3, width: 30, height: 30 },
    { id: 4, width: 10, height: 10 }, { id: 5, width: 64, height: 64 }, { id: 6, width: 15, height: 40 },
  ];

  it("puts grid cells the size of the largest layer, centered, with automatic columns", () => {
    const layout = packAtlas(sizes, { ...newAtlas([]), padding: 2 })!;
    expect(layout.width).toBe(2 + 3 * 66);
    expect(layout.height).toBe(2 + 2 * 66);
    expect(layout.sprites[3]).toMatchObject({ id: 4, x: 2, y: 68, width: 64, height: 64, left: 2 + 27, top: 68 + 27 });
  });

  it("follows the rows when columns are automatic", () => {
    const layout = packAtlas(sizes, { ...newAtlas([]), rows: 1 })!;
    expect(layout.width).toBe(6 * 64);
    expect(layout.height).toBe(64);
  });

  it("packs tightly without overlaps, inside the atlas, keeping the order", () => {
    const layout = packAtlas(sizes, { ...newAtlas([]), layout: "packed", padding: 1 })!;
    expect(layout.sprites.map((s) => s.id)).toEqual([1, 2, 3, 4, 5, 6]);
    for (const [i, a] of layout.sprites.entries()) {
      expect(a.x).toBeGreaterThanOrEqual(1);
      expect(a.x + a.width).toBeLessThanOrEqual(layout.width - 1);
      expect(a.y + a.height).toBeLessThanOrEqual(layout.height - 1);
      for (const b of layout.sprites.slice(i + 1)) expect(overlapping(a, b)).toBe(false);
    }
    const area = sizes.reduce((sum, s) => sum + (s.width + 1) * (s.height + 1), 0);
    expect(layout.width * layout.height).toBeLessThan(area * 1.6);
  });

  it("rounds sides up to powers of two", () => {
    const layout = packAtlas(sizes, { ...newAtlas([]), layout: "packed", powerOfTwo: true })!;
    expect(Math.log2(layout.width) % 1).toBe(0);
    expect(Math.log2(layout.height) % 1).toBe(0);
  });

  it("leaves out missing layers and the layers around the atlas", () => {
    const nodes = [
      toNode({ id: 1, kind: "frame", name: "Board", x: 0, y: 0, width: 500, height: 500, props: "{}" }),
      toNode({ id: 2, kind: "frame", name: "Atlas", parent_id: 1, width: 10, height: 10, props: JSON.stringify({ atlas: newAtlas([1, 2, 3, 9]) }) }),
      toNode({ id: 3, kind: "rect", name: "Coin", x: 40, y: 40, width: 16, height: 24, props: "{}" }),
    ];
    const layout = atlasLayout(source(nodes), 2)!;
    expect(layout.sprites.map((s) => s.id)).toEqual([3]);
    expect([layout.width, layout.height]).toEqual([16, 24]);
  });
});

describe("sprite animation", () => {
  it("cuts a layer into its grid, up to the frame count", () => {
    const sheet = toNode({ id: 1, kind: "image", name: "Walk", width: 128, height: 64,
      props: JSON.stringify({ animation: { columns: 4, rows: 2, count: 6, fps: 12, playback: "loop" } }) });
    const frames = animationFrames(source([sheet]), 1);
    expect(frames).toHaveLength(6);
    expect(frames[5]).toEqual({ x: 32, y: 32, width: 32, height: 32 });
  });

  it("plays ping-pong back without repeating the ends", () => {
    expect(playOrder(4, "ping-pong")).toEqual([0, 1, 2, 3, 2, 1]);
    expect(playOrder(3, "once")).toEqual([0, 1, 2]);
  });
});
