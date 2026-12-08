// Atlases (frames showing export layers packed together) and the frames of sprite animations.
import { boundsOf, cornersOf, type Atlas, type DesignNode, type Playback, type Rect, type Rigid } from "./model";

export interface BoxSource {
  node(id: number): DesignNode | undefined;
  world(id: number): Rigid;
}

export interface Size {
  id: number;
  width: number;
  height: number;
}

// A layer in an atlas: its cell (x, y, width, height, the rectangle the image data names) and where the top left of
// its export goes.
export interface Sprite extends Size {
  x: number;
  y: number;
  left: number;
  top: number;
}

export interface PackedAtlas {
  width: number;
  height: number;
  sprites: Sprite[];
}

// How far strokes and shadows reach out of a layer's box.
export function exportReach(n: DesignNode): number {
  return Math.max(0,
    ...n.props.strokes.filter((s) => s.visible).map((s) => (n.kind === "line" || s.align === "center" ? s.width / 2 : s.align === "outside" ? s.width : 0)),
    ...n.props.effects.filter((e) => e.visible && e.kind === "drop-shadow").map((e) => Math.max(Math.abs(e.x), Math.abs(e.y)) + e.blur + Math.max(0, e.spread)),
    ...n.props.effects.filter((e) => e.visible && e.kind === "layer-blur").map((e) => e.blur));
}

// What a layer's export shows, on the page.
export function exportBox(src: BoxSource, id: number): Rect {
  const n = src.node(id)!;
  const box = boundsOf(cornersOf(src.world(id), n.width, n.height));
  const reach = exportReach(n);
  return { left: box.left - reach, top: box.top - reach, right: Math.max(box.left + 1, box.right) + reach, bottom: Math.max(box.top + 1, box.bottom) + reach };
}

const powerOfTwo = (v: number) => 2 ** Math.ceil(Math.log2(Math.max(1, v)));
const area = (w: number, h: number, pow2: boolean) => (pow2 ? powerOfTwo(w) * powerOfTwo(h) : w * h);

function packGrid(items: Size[], atlas: Atlas): PackedAtlas {
  const p = atlas.padding;
  const cellW = Math.max(...items.map((s) => s.width));
  const cellH = Math.max(...items.map((s) => s.height));
  const columns = Math.min(items.length, Math.max(1, Math.round(atlas.columns)
    || (atlas.rows > 0 ? Math.ceil(items.length / Math.round(atlas.rows)) : Math.ceil(Math.sqrt(items.length)))));
  const rows = Math.ceil(items.length / columns);
  const sprites = items.map((s, i) => {
    const x = p + (i % columns) * (cellW + p);
    const y = p + Math.floor(i / columns) * (cellH + p);
    return { ...s, x, y, width: cellW, height: cellH, left: x + (cellW - s.width) / 2, top: y + (cellH - s.height) / 2 };
  });
  return { width: p + columns * (cellW + p), height: p + rows * (cellH + p), sprites };
}

interface Free {
  x: number;
  y: number;
  w: number;
  h: number;
}

// MaxRects at a fixed width, each rectangle put as high, then as far left, as it fits.
function packAtWidth(items: Size[], width: number): { x: number; y: number }[] | null {
  let free: Free[] = [{ x: 0, y: 0, w: width, h: 1e9 }];
  const places: { x: number; y: number }[] = [];
  for (const item of items) {
    let best: Free | null = null;
    for (const f of free)
      if (item.width <= f.w && item.height <= f.h && (!best || f.y < best.y || (f.y === best.y && f.x < best.x))) best = f;
    if (!best) return null;
    const placed = { x: best.x, y: best.y, w: item.width, h: item.height };
    places.push({ x: placed.x, y: placed.y });
    const next: Free[] = [];
    for (const f of free) {
      if (placed.x >= f.x + f.w || placed.x + placed.w <= f.x || placed.y >= f.y + f.h || placed.y + placed.h <= f.y) {
        next.push(f);
        continue;
      }
      if (placed.x > f.x) next.push({ ...f, w: placed.x - f.x });
      if (placed.x + placed.w < f.x + f.w) next.push({ ...f, x: placed.x + placed.w, w: f.x + f.w - placed.x - placed.w });
      if (placed.y > f.y) next.push({ ...f, h: placed.y - f.y });
      if (placed.y + placed.h < f.y + f.h) next.push({ ...f, y: placed.y + placed.h, h: f.y + f.h - placed.y - placed.h });
    }
    free = next.filter((a, i) => !next.some((b, j) => j !== i
      && a.x >= b.x && a.y >= b.y && a.x + a.w <= b.x + b.w && a.y + a.h <= b.y + b.h && (j < i || a.x !== b.x || a.y !== b.y || a.w !== b.w || a.h !== b.h)));
  }
  return places;
}

// Tries widths around a square and keeps the smallest result, then the squarest.
function packTight(items: Size[], atlas: Atlas): PackedAtlas {
  const p = atlas.padding;
  const padded = items.map((s) => ({ ...s, width: s.width + p, height: s.height + p }));
  const order = padded.map((_, i) => i).sort((a, b) => padded[b].height - padded[a].height || padded[b].width - padded[a].width || a - b);
  const sorted = order.map((i) => padded[i]);
  const widest = Math.max(...padded.map((s) => s.width));
  const total = padded.reduce((sum, s) => sum + s.width, 0);
  const side = Math.sqrt(padded.reduce((sum, s) => sum + s.width * s.height, 0));
  const widths = new Set<number>([widest, total]);
  for (let f = 0.7; f <= 2.01; f += 0.1) widths.add(Math.ceil(side * f));
  if (atlas.powerOfTwo) for (let w = powerOfTwo(widest); w < total * 2; w *= 2) widths.add(w);
  let best: { places: { x: number; y: number }[]; width: number; height: number } | null = null;
  for (const w of widths) {
    if (w < widest || w > total) continue;
    const places = packAtWidth(sorted, w);
    if (!places) continue;
    const width = Math.max(...places.map((at, i) => at.x + sorted[i].width)) + p;
    const height = Math.max(...places.map((at, i) => at.y + sorted[i].height)) + p;
    const size = area(width, height, atlas.powerOfTwo);
    const bestSize = best ? area(best.width, best.height, atlas.powerOfTwo) : Infinity;
    if (size < bestSize || (size === bestSize && Math.abs(width - height) < Math.abs(best!.width - best!.height)))
      best = { places, width, height };
  }
  const sprites = new Array<Sprite>(items.length);
  order.forEach((i, k) => {
    const s = items[i];
    const x = best!.places[k].x + p;
    const y = best!.places[k].y + p;
    sprites[i] = { ...s, x, y, left: x, top: y };
  });
  return { width: best!.width, height: best!.height, sprites };
}

export function packAtlas(items: Size[], atlas: Atlas): PackedAtlas | null {
  if (items.length === 0) return null;
  const sized = items.map((s) => ({ ...s, width: Math.ceil(s.width), height: Math.ceil(s.height) }));
  const layout = atlas.layout === "packed" ? packTight(sized, atlas) : packGrid(sized, atlas);
  if (!atlas.powerOfTwo) return layout;
  return { ...layout, width: powerOfTwo(layout.width), height: powerOfTwo(layout.height) };
}

// The layers an atlas can show: there, and not the atlas or a layer around it.
export function atlasSources(src: BoxSource, atlasId: number): number[] {
  const around = new Set<number>();
  for (let n = src.node(atlasId); n; n = n.parentId === null ? undefined : src.node(n.parentId)) around.add(n.id);
  return (src.node(atlasId)?.props.atlas?.sources ?? []).filter((id) => src.node(id) && !around.has(id));
}

export function atlasLayout(src: BoxSource, atlasId: number): PackedAtlas | null {
  const atlas = src.node(atlasId)?.props.atlas;
  if (!atlas) return null;
  return packAtlas(atlasSources(src, atlasId).map((id) => {
    const box = exportBox(src, id);
    return { id, width: box.right - box.left, height: box.bottom - box.top };
  }), atlas);
}

// Where each sprite's export box goes in the atlas: translate by this, then the layer's place on the page.
export function spriteShift(src: BoxSource, sprite: Sprite): { x: number; y: number } {
  const box = exportBox(src, sprite.id);
  return { x: sprite.left - box.left, y: sprite.top - box.top };
}

// The frames of a layer's animation, in its own coordinates.
export function animationFrames(src: BoxSource, id: number): { x: number; y: number; width: number; height: number }[] {
  const n = src.node(id);
  const a = n?.props.animation;
  if (!n || !a) return [];
  let frames: { x: number; y: number; width: number; height: number }[];
  if (n.props.atlas) frames = atlasLayout(src, id)?.sprites ?? [];
  else {
    const columns = Math.max(1, Math.round(a.columns));
    const rows = Math.max(1, Math.round(a.rows));
    const width = n.width / columns;
    const height = n.height / rows;
    frames = Array.from({ length: columns * rows }, (_, i) => ({ x: (i % columns) * width, y: Math.floor(i / columns) * height, width, height }));
  }
  return a.count > 0 ? frames.slice(0, Math.round(a.count)) : frames;
}

// Frame numbers in the order they play: ping-pong goes back without showing the ends twice.
export function playOrder(count: number, playback: Playback): number[] {
  const forward = Array.from({ length: count }, (_, i) => i);
  return playback === "ping-pong" ? [...forward, ...forward.slice(1, -1).reverse()] : forward;
}

// The sprites' places as JSON for game engines (TexturePacker's array format, which Phaser and PixiJS read).
export function atlasData(layout: PackedAtlas, names: (id: number) => string, image: string, scale: number): string {
  const s = (v: number) => Math.round(v * scale);
  return JSON.stringify({
    frames: layout.sprites.map((sprite) => ({
      filename: names(sprite.id),
      frame: { x: s(sprite.x), y: s(sprite.y), w: s(sprite.width), h: s(sprite.height) },
      rotated: false,
      trimmed: false,
      spriteSourceSize: { x: 0, y: 0, w: s(sprite.width), h: s(sprite.height) },
      sourceSize: { w: s(sprite.width), h: s(sprite.height) },
    })),
    meta: { app: "MakeWork", image, size: { w: s(layout.width), h: s(layout.height) }, scale: String(scale) },
  }, null, 2);
}
