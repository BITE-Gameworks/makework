import { beforeEach, expect, it, vi } from "vitest";
import { ShownError, type PluginClient } from "../../../../src/api/client";
import type { PaintContent } from "../../../../src/plugins/builtin/paint/content";
import { toLayer, toStroke, type PaintFile } from "../../../../src/plugins/builtin/paint/model";
import { PaintDoc } from "../../../../src/plugins/builtin/paint/raster";

// A canvas of one number per pixel: painting adds to it, so a stroke painted twice shows.
class FakeCanvas {
  private cells: number[] | null = null;
  constructor(public width = 1, public height = 1) {}
  get pixels() { return (this.cells ??= Array<number>(this.width * this.height).fill(0)); }
  set pixels(next: number[]) { this.cells = next; }
  private each(x: number, y: number, w: number, h: number, change: (at: number, dx: number, dy: number) => void) {
    for (let dy = 0; dy < h; dy++) for (let dx = 0; dx < w; dx++)
      if (x + dx >= 0 && y + dy >= 0 && x + dx < this.width && y + dy < this.height) change((y + dy) * this.width + x + dx, dx, dy);
  }
  getContext() {
    const context = {
      canvas: this, globalAlpha: 1, globalCompositeOperation: "source-over",
      save() {}, restore() { context.globalCompositeOperation = "source-over"; context.globalAlpha = 1; },
      clearRect: (x: number, y: number, w: number, h: number) => this.each(x, y, w, h, (at) => { this.pixels[at] = 0; }),
      getImageData: (x: number, y: number, w: number, h: number) => {
        const data = Array<number>(w * h).fill(0);
        this.each(x, y, w, h, (at, dx, dy) => { data[dy * w + dx] = this.pixels[at]!; });
        return { data, width: w, height: h };
      },
      putImageData: (image: { data: number[]; width: number; height: number }, x: number, y: number) =>
        this.each(x, y, image.width, image.height, (at, dx, dy) => { this.pixels[at] = image.data[dy * image.width + dx]!; }),
      drawImage: (image: FakeCanvas, ...a: number[]) => {
        const [sx, sy, w, h, x, y] = a.length === 8 ? [a[0]!, a[1]!, a[2]!, a[3]!, a[4]!, a[5]!] : [0, 0, image.width, image.height, a[0]!, a[1]!];
        this.each(x, y, w, h, (at, dx, dy) => {
          this.pixels[at]! += image.pixels[(sy + dy) * image.width + sx + dx]! * context.globalAlpha;
        });
      },
    };
    return context;
  }
  toBlob(done: (blob: Blob) => void) {
    const blob = new Blob([JSON.stringify([this.width, this.height, this.pixels])]);
    queueMicrotask(() => done(blob));
  }
}
vi.stubGlobal("document", { createElement: () => new FakeCanvas() });
vi.stubGlobal("createImageBitmap", async (blob: Blob) => {
  const [w, h, pixels] = JSON.parse(await blob.text()) as [number, number, number[]];
  return Object.assign(new FakeCanvas(w, h), { pixels });
});

const file: PaintFile = { id: 1, channelId: 1, parentId: null, kind: "file", name: "Lighthouse", width: 4, height: 1, scale: 1, background: "", pixelArt: false, grid: false, paletteId: null, image: "", mask: "" };
type Row = Record<string, string | number | boolean | null>;
let layer: Row;
let strokes: Row[];
let stored: Map<string, Blob>;
let nextId: number;
let clock: number;
// Resolves writes of rows, and of content, when a test says so.
let heldRows: Promise<void> | null;
let heldContent: Promise<void> | null;

const api = {
  async insert(_table: string, row: Row) {
    if (heldRows) await heldRows;
    const id = nextId++;
    strokes.push({ ...row, id, created_at: String(clock++).padStart(6, "0") });
    return id;
  },
  async batch(changes: unknown) { return changes; },
} as unknown as PluginClient;
vi.mock("../../../../src/plugins/builtin/paint/data", async (original) => ({
  ...await original<object>(),
  bakeLayer: async (_api: unknown, _layer: number, hash: string, ids: number[]) => {
    strokes = strokes.filter((s) => !ids.includes(Number(s.id)));
    layer = { ...layer, hash };
  },
}));
const content: PaintContent = {
  read: async (url) => stored.get(url) ?? null,
  async store(blob) {
    if (heldContent) await heldContent;
    const url = `mwc:${stored.size}`;
    stored.set(url, blob);
    return url;
  },
};
const hold = () => {
  let release!: () => void;
  const held = new Promise<void>((done) => { release = done; });
  return { held, release };
};

beforeEach(() => {
  const base = new FakeCanvas(4, 1);
  base.pixels = [100, 100, 100, 100];
  stored = new Map([["mwc:base", new Blob([JSON.stringify([4, 1, base.pixels])])]]);
  layer = { id: 7, file_id: 1, name: "Layer 1", hash: "mwc:base", z: 1 };
  strokes = [];
  nextId = 1;
  clock = 0;
  heldRows = heldContent = null;
});

const load = (doc: PaintDoc) => doc.sync(file, [toLayer(layer)], strokes.map((s) => toStroke(s)));
const shown = (doc: PaintDoc) => (doc.pixels(7) as unknown as FakeCanvas).pixels;
const opened = async () => {
  const doc = new PaintDoc(api, content, file, () => {});
  await load(doc);
  return doc;
};
const viewed = async () => {
  const doc = await opened();
  doc.onFail = () => {};
  return doc;
};
// A dot of 1 at x.
const paint = (doc: PaintDoc, x: number) => {
  const buffer = new FakeCanvas(4, 1);
  buffer.pixels[x] = 1;
  return doc.commit(7, buffer as unknown as HTMLCanvasElement, { x, y: 0, w: 1, h: 1 }, "over", 1, false);
};

it("keeps a stroke that isn't saved yet when the layer is drawn anew from its rows", async () => {
  const doc = await viewed();
  const { held, release } = hold();
  heldRows = held;
  const painted = paint(doc, 1);
  stored.set("mwc:other", stored.get("mwc:base")!);
  layer = { ...layer, hash: "mwc:other" };
  await load(doc);
  expect(shown(doc)).toEqual([100, 101, 100, 100]);
  release();
  await painted;
  await doc.settled();
  await load(doc);
  expect(shown(doc)).toEqual([100, 101, 100, 100]);
  expect(shown(await opened())).toEqual([100, 101, 100, 100]);
});

it("keeps every stroke, once each, while a layer is baked and painted on", async () => {
  const doc = await viewed();
  for (let i = 0; i < 50; i++) {
    await paint(doc, 0);
    await doc.settled();
    await load(doc);
  }
  const { held, release } = hold();
  heldContent = held;
  const baking = doc.bake(7);
  await paint(doc, 2);
  await doc.settled();
  await load(doc);
  release();
  heldContent = null;
  await baking;
  for (let i = 0; i < 3; i++) await load(doc);
  expect(shown(doc)).toEqual([150, 100, 101, 100]);
  expect(shown(await opened())).toEqual([150, 100, 101, 100]);
  expect(layer.hash).not.toBe("mwc:base");
});

it("undoes one stroke at a time, at once, while saving is slow", async () => {
  const doc = await viewed();
  const { held, release } = hold();
  heldRows = held;
  const first = (await paint(doc, 1))!;
  const second = (await paint(doc, 2))!;
  await second.undo();
  expect(shown(doc)).toEqual([100, 101, 100, 100]);
  await first.undo();
  expect(shown(doc)).toEqual([100, 100, 100, 100]);
  await first.redo();
  release();
  await doc.settled();
  await load(doc);
  expect(shown(doc)).toEqual([100, 101, 100, 100]);
});

it("doesn't take an image that can't be read for an empty layer", async () => {
  const good = stored.get("mwc:base")!;
  stored.delete("mwc:base");
  const doc = await viewed();
  expect(doc.complete).toBe(false);
  await expect(paint(doc, 1)).rejects.toThrow(ShownError);
  await doc.bake(7);
  expect(layer.hash).toBe("mwc:base");
  stored.set("mwc:base", good);
  await load(doc);
  expect(doc.complete).toBe(true);
  expect(shown(doc)).toEqual([100, 100, 100, 100]);
  doc.close();
});

it("goes on showing a layer whose new image hasn't arrived", async () => {
  const doc = await viewed();
  layer = { ...layer, hash: "mwc:later" };
  await load(doc);
  expect(shown(doc)).toEqual([100, 100, 100, 100]);
  expect(doc.isPartial(7)).toBe(true);
  doc.close();
});

it("says when a stroke couldn't be saved, and saves the next", async () => {
  const failures: unknown[] = [];
  const doc = await viewed();
  doc.onFail = (e) => failures.push(e);
  heldRows = Promise.reject(new Error("no"));
  await paint(doc, 1);
  await doc.settled();
  heldRows = null;
  await paint(doc, 2);
  await doc.settled();
  expect(failures).toHaveLength(1);
  expect(strokes).toHaveLength(1);
  expect(doc.unsaved).toBe(0);
});

it("waits for the save where no view is open, like for agents", async () => {
  const doc = await opened();
  await paint(doc, 3);
  expect(strokes).toHaveLength(1);
});

it("still sends undo after its view closed", async () => {
  const doc = await viewed();
  const step = (await paint(doc, 1))!;
  await doc.settled();
  doc.close();
  await step.undo();
  await doc.settled();
  expect(shown(await opened())).toEqual([100, 100, 100, 100]);
});
