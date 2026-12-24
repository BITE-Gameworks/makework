// Image layers in a rig: their meshes, and one picture cut into a part for each bone with Segment Anything.
import { imageCredits } from "./credits";
import { ShownError } from "../../../api/client";
import type { Segmenter } from "../../../core/ai/segment";
import type { ImageGenRequest, ImageModelInfo } from "../../../core/imageGen";
import { familySide, generationSize } from "../../../core/imageSizes";
import type { NewNode } from "./data";
import type { Editor } from "./editor";
import { regionsFrom } from "../canvas/regions";
import { makeMesh, type Mesh } from "./mesh";
import { findIslands, solidAlpha } from "./islands";
import { apply, between, boxAt, compose, defaultProps, type Change, type DesignNode, type Point, type Rigid } from "./model";
import { boneWorlds, inverse, tailOf, type Rig } from "./rig";
import { rigFrameOf } from "./rigActions";

// Segment Anything looks at pictures this many pixels a side and answers with masks this many a side.
const samSide = 1024;
const maskSide = 256;

// Whether any pixel in a box area (layer units) is more than faintly there.
function opacity(canvas: { width: number; height: number; data: Uint8ClampedArray }, width: number, height: number) {
  const data = canvas.data;
  const [sx, sy] = [canvas.width / width, canvas.height / height];
  return (x0: number, y0: number, x1: number, y1: number) => {
    for (let y = Math.floor(y0 * sy); y < Math.min(canvas.height, Math.ceil(y1 * sy)); y++)
      for (let x = Math.floor(x0 * sx); x < Math.min(canvas.width, Math.ceil(x1 * sx)); x++)
        if (data[(y * canvas.width + x) * 4 + 3] > 24) return true;
    return false;
  };
}

// A mesh `cells` across for an image layer from its picture file, bending with the frame's bones: the bone it was on
// and the bones next to it, or all of them. `layer` is its place in the frame. Works off the page too.
export async function meshFor(blob: Blob, n: DesignNode, rig: Rig, layer: Rigid, cells: number): Promise<Mesh> {
  const near = n.props.bone ?? n.props.mesh?.bones[0] ?? null;
  const bones = near === null ? rig.bones.map((b) => b.id)
    : rig.bones.filter((b) => b.id === near || b.parent === near || rig.bones.find((x) => x.id === near)?.parent === b.id).map((b) => b.id);
  const bitmap = await createImageBitmap(blob);
  const scale = Math.max(n.width / bitmap.width, n.height / bitmap.height);
  const [cropW, cropH] = [n.width / scale, n.height / scale];
  const fit = Math.min(1, 256 / Math.max(cropW, cropH));
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(cropW * fit)), Math.max(1, Math.round(cropH * fit)));
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(bitmap, (bitmap.width - cropW) / 2, (bitmap.height - cropH) / 2, cropW, cropH, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const pixels = { width: canvas.width, height: canvas.height, data: ctx.getImageData(0, 0, canvas.width, canvas.height).data };
  const mesh = makeMesh(n.width, n.height, Math.round(cells), opacity(pixels, n.width, n.height), layer, rig, bones);
  if (!mesh.triangles.length) throw new ShownError("The picture is clear everywhere, so there is nothing to mesh.");
  return mesh;
}

export async function meshLayer(ed: Editor, id: number, cells: number) {
  const n = ed.baseNode(id);
  const frame = n ? rigFrameOf(ed, id) : null;
  const rig = frame === null ? undefined : ed.baseNode(frame)?.props.rig;
  if (!n || n.kind !== "image" || frame === null || !rig?.bones.length) throw new ShownError("Meshes are for pictures inside a frame with bones.");
  const blob = n.url ? await ed.image(n.url) : null;
  if (!blob) throw new ShownError("This picture isn't on this device yet; wait for it to arrive.");
  const mesh = await meshFor(blob, n, rig, compose(inverse(ed.baseWorld(frame)), ed.baseWorld(id)), cells);
  ed.update(new Map([[id, { props: { ...n.props, mesh, bone: null } }]]), n.props.mesh ? "Remake mesh" : "Make mesh", "design-bone");
}

export function unmeshLayer(ed: Editor, id: number) {
  const n = ed.baseNode(id);
  if (!n?.props.mesh) return;
  ed.update(new Map([[id, { props: { ...n.props, mesh: null, bone: n.props.mesh.bones[0] ?? null } }]]), "Remove mesh", "design-bone");
}

// What cutting by bone works with: Segment Anything when there is one, and for filling hidden areas an image model.
export interface CutAi {
  segmenter: Segmenter | null;
  imageModels: () => Promise<ImageModelInfo[]>;
  image: (target: { model?: string }, request: Omit<ImageGenRequest, "model">) => Promise<string[]>;
}

// What goes where a part was covered by others: nothing, its own colors spread over it, or what an image model paints.
export type CutFill = { prompt: string } | "colors" | null;

// Which bones a cut uses (their ids; empty: every bone over the picture), and whether dark outlines go with the
// smaller part next to them (an arm's outline with the arm, not the body it lies on).
export interface CutOptions {
  bones?: string[];
  outlines?: boolean;
}

// Each mask cell's bone (an index into rig.bones, -1 for empty), with the picture it was read from.
async function cutLabels(blob: Blob, n: DesignNode, rig: Rig, toLayer: Rigid, segmenter: Segmenter | null, options: CutOptions,
  onStatus: (text: string) => void) {
  onStatus("Looking at the picture...");
  const canvas = await pictureFrom(blob, n, 2048);
  const square = new OffscreenCanvas(samSide, samSide);
  const sctx = square.getContext("2d")!;
  sctx.drawImage(canvas, 0, 0, samSide, samSide);
  const look = segmenter ? await segmenter.look(sctx.getImageData(0, 0, samSide, samSide).data) : "";

  // Each bone's middle, in the picture's box and in mask cells.
  const worlds = boneWorlds(rig);
  const middles = rig.bones.map((b) => {
    const w = worlds.get(b.id)!;
    const tail = tailOf(w, b.length);
    return apply(toLayer, { x: (w.origin.x + tail.x) / 2, y: (w.origin.y + tail.y) / 2 });
  });
  const segments = rig.bones.map((b) => {
    const w = worlds.get(b.id)!;
    return [apply(toLayer, w.origin), apply(toLayer, tailOf(w, b.length))] as const;
  });
  const chosen = options.bones?.length ? new Set(options.bones) : null;
  const inside = middles.map((m, i) => m.x >= 0 && m.y >= 0 && m.x <= n.width && m.y <= n.height && (!chosen || chosen.has(rig.bones[i].id)));
  if (!inside.some(Boolean)) throw new ShownError("None of the bones used is over the picture: place them on it first.");
  const masks: (Uint8Array | null)[] = [];
  // Without Segment Anything each part is what its bone reaches by following the picture's colors.
  const followed = segmenter ? null : followBones(canvas, segments.map(([a, b], i) => (inside[i] ? [a, b] : null)), n);
  for (let i = 0; i < rig.bones.length; i++) {
    if (!segmenter || !inside[i]) {
      masks.push(null);
      continue;
    }
    onStatus(`Finding ${rig.bones[i].name}...`);
    const at = (p: { x: number; y: number }) => ({ x: (p.x / n.width) * samSide, y: (p.y / n.height) * samSide });
    masks.push(await segmenter.mask(look, {
      points: middles.map((m, j) => ({ ...at(m), include: j === i })).filter((_, j) => inside[j]),
    }));
  }
  onStatus("Cutting the parts...");
  // Each mask cell goes to the bone most likely there, or else the nearest bone.
  const labels = new Int16Array(maskSide * maskSide).fill(-1);
  const pixels = canvas.getContext("2d", { willReadFrequently: true })!.getImageData(0, 0, canvas.width, canvas.height).data;
  const cellOpaque = (cx: number, cy: number) => {
    const [x0, y0] = [Math.floor((cx / maskSide) * canvas.width), Math.floor((cy / maskSide) * canvas.height)];
    const [x1, y1] = [Math.ceil(((cx + 1) / maskSide) * canvas.width), Math.ceil(((cy + 1) / maskSide) * canvas.height)];
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (pixels[(y * canvas.width + x) * 4 + 3] > 24) return true;
    return false;
  };
  for (let cy = 0; cy < maskSide; cy++)
    for (let cx = 0; cx < maskSide; cx++) {
      if (!cellOpaque(cx, cy)) continue;
      const i = cy * maskSide + cx;
      let best = followed ? followed[i]! : -1;
      let likely = 96;
      masks.forEach((m, b) => {
        if (m && m[i] > likely) {
          likely = m[i];
          best = b;
        }
      });
      if (best < 0) {
        const p = { x: ((cx + 0.5) / maskSide) * n.width, y: ((cy + 0.5) / maskSide) * n.height };
        let nearest = Infinity;
        segments.forEach(([a, b], k) => {
          if (!inside[k]) return;
          const d = distanceToSegment(p, a, b);
          if (d < nearest) {
            nearest = d;
            best = k;
          }
        });
      }
      labels[i] = best;
    }
  if (options.outlines) keepOutlines(labels, pixels, canvas.width, canvas.height);
  return { canvas, pixels, labels };
}

// Each mask cell's bone, found from the cells under the bones (in the picture's box; null: not used).
function followBones(canvas: OffscreenCanvas, bones: (readonly [Point, Point] | null)[], n: DesignNode): Int16Array {
  const small = new OffscreenCanvas(maskSide, maskSide);
  const ctx = small.getContext("2d")!;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(canvas, 0, 0, maskSide, maskSide);
  const seeds = new Int16Array(maskSide * maskSide).fill(-1);
  bones.forEach((bone, label) => {
    if (!bone) return;
    const [a, b] = bone;
    // The joints are shared with the next bone, so only the middle of each counts as surely its own.
    for (let t = 0.2; t <= 0.8; t += 0.004) {
      const cx = Math.floor(((a.x + (b.x - a.x) * t) / n.width) * maskSide);
      const cy = Math.floor(((a.y + (b.y - a.y) * t) / n.height) * maskSide);
      if (cx >= 0 && cy >= 0 && cx < maskSide && cy < maskSide) seeds[cy * maskSide + cx] = label;
    }
  });
  return regionsFrom(ctx.getImageData(0, 0, maskSide, maskSide).data, maskSide, maskSide, seeds, true).labels;
}

// Dark outline cells go to the smallest part among the parts around them, since an outline usually rings the part
// drawn over another (the arm over the body).
function keepOutlines(labels: Int16Array, pixels: Uint8ClampedArray, width: number, height: number) {
  const dark = new Uint8Array(labels.length);
  for (let cy = 0; cy < maskSide; cy++)
    for (let cx = 0; cx < maskSide; cx++) {
      const i = cy * maskSide + cx;
      if (labels[i] < 0) continue;
      let [sum, count] = [0, 0];
      for (let y = Math.floor((cy / maskSide) * height); y < Math.ceil(((cy + 1) / maskSide) * height); y++)
        for (let x = Math.floor((cx / maskSide) * width); x < Math.ceil(((cx + 1) / maskSide) * width); x++) {
          const k = (y * width + x) * 4;
          if (pixels[k + 3] <= 24) continue;
          sum += 0.299 * pixels[k] + 0.587 * pixels[k + 1] + 0.114 * pixels[k + 2];
          count++;
        }
      if (count && sum / count < 70) dark[i] = 1;
    }
  const area = new Map<number, number>();
  for (let i = 0; i < labels.length; i++) if (labels[i] >= 0 && !dark[i]) area.set(labels[i], (area.get(labels[i]) ?? 0) + 1);
  const reach = Math.max(2, Math.round(maskSide * 0.015));
  const next = Int16Array.from(labels);
  for (let i = 0; i < labels.length; i++) {
    if (!dark[i]) continue;
    const [cx, cy] = [i % maskSide, Math.floor(i / maskSide)];
    let best = -1;
    for (let y = Math.max(0, cy - reach); y <= Math.min(maskSide - 1, cy + reach); y++)
      for (let x = Math.max(0, cx - reach); x <= Math.min(maskSide - 1, cx + reach); x++) {
        const l = labels[y * maskSide + x];
        if (l < 0 || dark[y * maskSide + x]) continue;
        if (best < 0 || (area.get(l) ?? 0) < (area.get(best) ?? 0)) best = l;
      }
    if (best >= 0) next[i] = best;
  }
  labels.set(next);
}

// Distinct colors for a preview's parts.
const previewColor = (i: number) => `hsl(${(i * 137.5) % 360} 85% 50%)`;

// The picture with each part a color and its bone's name on it, to check a cut before making it.
export async function cutPreview(blob: Blob, n: DesignNode, rig: Rig, toLayer: Rigid, segmenter: Segmenter | null, options: CutOptions,
  onStatus: (text: string) => void): Promise<Blob> {
  const { canvas, labels } = await cutLabels(blob, n, rig, toLayer, segmenter, options, onStatus);
  const side = 768;
  const scale = Math.min(1, side / Math.max(canvas.width, canvas.height));
  const out = new OffscreenCanvas(Math.max(1, Math.round(canvas.width * scale)), Math.max(1, Math.round(canvas.height * scale)));
  const ctx = out.getContext("2d")!;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.drawImage(canvas, 0, 0, out.width, out.height);
  const tint = new OffscreenCanvas(maskSide, maskSide);
  const tctx = tint.getContext("2d")!;
  const sums = new Map<number, [number, number, number]>();
  for (let i = 0; i < labels.length; i++) {
    if (labels[i] < 0) continue;
    tctx.fillStyle = previewColor(labels[i]);
    tctx.fillRect(i % maskSide, Math.floor(i / maskSide), 1, 1);
    const s = sums.get(labels[i]) ?? [0, 0, 0];
    sums.set(labels[i], [s[0] + (i % maskSide), s[1] + Math.floor(i / maskSide), s[2] + 1]);
  }
  ctx.globalAlpha = 0.45;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(tint, 0, 0, out.width, out.height);
  ctx.globalAlpha = 1;
  ctx.font = `bold ${Math.max(12, Math.round(out.width / 40))}px sans-serif`;
  ctx.textAlign = "center";
  for (const [label, [sx, sy, count]] of sums) {
    const [x, y] = [((sx / count + 0.5) / maskSide) * out.width, ((sy / count + 0.5) / maskSide) * out.height];
    ctx.lineWidth = 3;
    ctx.strokeStyle = "#ffffff";
    ctx.strokeText(rig.bones[label].name, x, y);
    ctx.fillStyle = "#000000";
    ctx.fillText(rig.bones[label].name, x, y);
  }
  return await out.convertToBlob({ type: "image/png" });
}

// The parts of a picture for each bone it covers, each a little larger than its share so they overlap where they
// turn. `toLayer` takes the frame's coordinates into the picture's box. With `fill`, an image model paints what each
// part has behind the parts over it (where the arm covered the body), so nothing is missing when they turn;
// `fill.prompt` says what the picture shows. Works off the page too.
export async function cutPicture(blob: Blob, n: DesignNode, rig: Rig, toLayer: Rigid, ai: CutAi, fill: CutFill,
  onStatus: (text: string) => void, options: CutOptions = {}): Promise<(SplitPart & { bone: string })[]> {
  const model = fill && fill !== "colors" ? (await ai.imageModels().catch(() => [])).find((m) => m.kind === "checkpoint") : undefined;
  if (fill && fill !== "colors" && !model) throw new ShownError("Filling hidden areas needs an image model: download one on an AI Node (Settings, AI).");
  const { canvas, pixels, labels } = await cutLabels(blob, n, rig, toLayer, ai.segmenter, options, onStatus);
  const grow = Math.max(2, Math.round(maskSide * 0.012));
  const reach = Math.round(maskSide * 0.06);
  const parts: (SplitPart & { bone: string })[] = [];
  for (let b = 0; b < rig.bones.length; b++) {
    const own = dilate(labels, b, grow);
    if (!own.some(Boolean)) continue;
    // What other parts cover near this one, which shows when they move.
    const near = fill ? dilate(labels, b, grow + reach) : own;
    const hidden = new Uint8Array(own.length);
    let hiddenCount = 0;
    for (let i = 0; i < own.length; i++)
      if (near[i] && !own[i] && labels[i] >= 0) {
        hidden[i] = 1;
        hiddenCount++;
      }
    const part = new Uint8Array(own.length);
    for (let i = 0; i < own.length; i++) part[i] = own[i] || hidden[i];
    let [left, top, right, bottom] = [maskSide, maskSide, -1, -1];
    let [sx, sy, count] = [0, 0, 0];
    for (let i = 0; i < part.length; i++) {
      if (!part[i]) continue;
      const [cx, cy] = [i % maskSide, Math.floor(i / maskSide)];
      left = Math.min(left, cx);
      top = Math.min(top, cy);
      right = Math.max(right, cx + 1);
      bottom = Math.max(bottom, cy + 1);
      sx += cx;
      sy += cy;
      count++;
    }
    const px = (c: number, side: number) => Math.round((c / maskSide) * side);
    const [x0, y0, x1, y1] = [px(left, canvas.width), px(top, canvas.height), px(right, canvas.width), px(bottom, canvas.height)];
    const out = new OffscreenCanvas(Math.max(1, x1 - x0), Math.max(1, y1 - y0));
    const octx = out.getContext("2d")!;
    const image = octx.createImageData(out.width, out.height);
    for (let y = y0; y < y1; y++)
      for (let x = x0; x < x1; x++) {
        const cell = Math.floor((y / canvas.height) * maskSide) * maskSide + Math.floor((x / canvas.width) * maskSide);
        if (!part[cell]) continue;
        const [from, to] = [(y * canvas.width + x) * 4, ((y - y0) * out.width + (x - x0)) * 4];
        image.data.set(pixels.subarray(from, from + 4), to);
      }
    octx.putImageData(image, 0, 0);
    if (fill === "colors" && hiddenCount) spreadColors(out, canvas, [x0, y0], hidden);
    else if (fill && fill !== "colors" && model && hiddenCount) {
      onStatus(`Painting behind ${rig.bones[b].name}...`);
      await paintHidden(ai, out, canvas, [x0, y0], hidden, model, `${fill.prompt}, ${rig.bones[b].name}`);
    }
    parts.push({
      name: `${n.name} ${rig.bones[b].name}`, bone: rig.bones[b].id, png: await out.convertToBlob({ type: "image/png" }),
      box: { x: (x0 / canvas.width) * n.width, y: (y0 / canvas.height) * n.height, width: (out.width / canvas.width) * n.width, height: (out.height / canvas.height) * n.height },
      middle: { x: ((sx / count + 0.5) / maskSide) * n.width, y: ((sy / count + 0.5) / maskSide) * n.height },
    });
  }
  if (!parts.length) throw new ShownError("No bone is over the picture: place the bones on it first.");
  return parts;
}

// Cuts a picture layer into a layer per bone (cutPicture), each on its bone, and hides it.
export async function cutIntoParts(ed: Editor, id: number, onStatus: (text: string | null) => void, fill: CutFill = null,
  options: CutOptions = {}) {
  const n = ed.baseNode(id);
  const frame = n ? rigFrameOf(ed, id) : null;
  const rig = frame === null ? undefined : ed.baseNode(frame)?.props.rig;
  if (!n || n.kind !== "image" || frame === null || !rig?.bones.length) throw new ShownError("Cutting into parts needs a picture inside a frame with bones.");
  const blob = n.url ? await ed.image(n.url) : null;
  if (!blob) throw new ShownError("This picture isn't on this device yet; wait for it to arrive.");
  try {
    const ai: CutAi = {
      segmenter: (await ed.ai?.segmenter()) ?? null,
      imageModels: () => ed.ai?.imageModels() ?? Promise.resolve([]),
      image: (target, request) => ed.ai!.image(target, request),
    };
    const parts = await cutPicture(blob, n, rig, compose(inverse(ed.baseWorld(id)), ed.baseWorld(frame)), ai, fill, onStatus, options);
    const stored = [];
    for (const part of parts) {
      const upload = await ed.storeFile(new File([part.png], `${part.name}.png`, { type: "image/png" }));
      stored.push({ ...part, url: upload.url, thumb: upload.thumb ?? null });
    }
    const siblings = ed.children(n.parentId);
    const above = siblings[siblings.indexOf(id) + 1];
    const nodes = splitNodes(n, stored, ed.baseWorld, { rig, frame }, above === undefined ? undefined : ed.baseNode(above)?.z);
    const ids = await ed.add(nodes, `Cut ${n.name} into parts`);
    ed.update(new Map<number, Change>([[id, { props: { ...n.props, visible: false } }]]), `Hide ${n.name}`, "hidden");
    ed.select(ids);
  } finally {
    onStatus(null);
  }
}

const dataUrl = async (canvas: OffscreenCanvas) => {
  const blob = await canvas.convertToBlob({ type: "image/png" });
  return await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("The picture couldn't be read."));
    reader.readAsDataURL(blob);
  });
};

// The hidden cells of a part as a mask its size, white where it was covered.
function hiddenMask(w: number, h: number, source: OffscreenCanvas, at: [number, number], hidden: Uint8Array): OffscreenCanvas {
  const mask = new OffscreenCanvas(w, h);
  const ctx = mask.getContext("2d")!;
  const cells = ctx.createImageData(w, h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const cell = Math.floor(((y + at[1]) / source.height) * maskSide) * maskSide + Math.floor(((x + at[0]) / source.width) * maskSide);
      if (hidden[cell]) cells.data.set([255, 255, 255, 255], (y * w + x) * 4);
    }
  ctx.putImageData(cells, 0, 0);
  return mask;
}

// Covers a part's hidden cells with its own colors from around them: smaller and smaller copies of the part, drawn under
// each other, so near colors win and far ones fill what is left.
function spreadColors(out: OffscreenCanvas, source: OffscreenCanvas, at: [number, number], hidden: Uint8Array) {
  const [w, h] = [out.width, out.height];
  const mask = hiddenMask(w, h, source, at, hidden);
  const octx = out.getContext("2d")!;
  octx.globalCompositeOperation = "destination-out";
  octx.drawImage(mask, 0, 0);
  const spread = new OffscreenCanvas(w, h);
  const sctx = spread.getContext("2d")!;
  sctx.imageSmoothingQuality = "high";
  sctx.globalCompositeOperation = "destination-over";
  for (let by = 2; by <= Math.max(w, h) * 2; by *= 2) {
    const small = new OffscreenCanvas(Math.max(1, Math.ceil(w / by)), Math.max(1, Math.ceil(h / by)));
    const c = small.getContext("2d")!;
    c.imageSmoothingQuality = "high";
    c.drawImage(out, 0, 0, small.width, small.height);
    // Drawn over itself, so thinly covered places count nearly in full.
    for (let k = 0; k < 3; k++) sctx.drawImage(small, 0, 0, w, h);
  }
  sctx.globalCompositeOperation = "destination-in";
  sctx.drawImage(mask, 0, 0);
  // Only where the picture has something, so the part doesn't grow past it.
  sctx.drawImage(source, at[0], at[1], w, h, 0, 0, w, h);
  octx.globalCompositeOperation = "destination-over";
  octx.drawImage(spread, 0, 0);
  octx.globalCompositeOperation = "source-over";
}

// Paints `out` (a part cut from `source` at `at`) where `hidden` (mask cells over the whole source) says other parts
// covered it, with an image model looking at the picture around it.
async function paintHidden(ai: CutAi, out: OffscreenCanvas, source: OffscreenCanvas, at: [number, number], hidden: Uint8Array,
  model: ImageModelInfo, prompt: string) {
  const [w, h] = [out.width, out.height];
  const size = generationSize(w, h, familySide(model.family));
  const image = new OffscreenCanvas(size.width, size.height);
  const ictx = image.getContext("2d")!;
  ictx.fillStyle = "#ffffff";
  ictx.fillRect(0, 0, size.width, size.height);
  ictx.drawImage(source, at[0], at[1], w, h, 0, 0, size.width, size.height);
  const mask = hiddenMask(w, h, source, at, hidden);
  const sent = new OffscreenCanvas(size.width, size.height);
  const sctx = sent.getContext("2d")!;
  sctx.fillStyle = "#000000";
  sctx.fillRect(0, 0, size.width, size.height);
  sctx.drawImage(mask, 0, 0, size.width, size.height);
  const [url] = await ai.image({ model: model.id }, {
    prompt, width: size.width, height: size.height, image: await dataUrl(image), mask: await dataUrl(sent), strength: 1,
  });
  if (!url) return;
  const painted = await createImageBitmap(await (await fetch(url)).blob());
  // Only inside the hidden cells, and only where the picture was (the silhouette stays).
  const layer = new OffscreenCanvas(w, h);
  const lctx = layer.getContext("2d")!;
  lctx.drawImage(painted, 0, 0, w, h);
  painted.close();
  lctx.globalCompositeOperation = "destination-in";
  lctx.drawImage(mask, 0, 0);
  lctx.drawImage(source, at[0], at[1], w, h, 0, 0, w, h);
  const octx = out.getContext("2d")!;
  octx.globalCompositeOperation = "destination-out";
  octx.drawImage(mask, 0, 0);
  octx.globalCompositeOperation = "source-over";
  octx.drawImage(layer, 0, 0);
}

// A picture file as it shows in a layer's box (cropped to fill it), up to `maxSide` pixels.
async function pictureFrom(blob: Blob, n: DesignNode, maxSide: number): Promise<OffscreenCanvas> {
  const bitmap = await createImageBitmap(blob);
  const scale = Math.max(n.width / bitmap.width, n.height / bitmap.height);
  const [cropW, cropH] = [n.width / scale, n.height / scale];
  const fit = Math.min(1, maxSide / Math.max(cropW, cropH));
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(cropW * fit)), Math.max(1, Math.round(cropH * fit)));
  canvas.getContext("2d")!.drawImage(bitmap, (bitmap.width - cropW) / 2, (bitmap.height - cropH) / 2, cropW, cropH, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas;
}

export interface SplitPart {
  name: string;
  png: Blob;
  box: { x: number; y: number; width: number; height: number };   // in the picture's box units
  middle: Point;
}

// The parts of a picture: one per island (`shapes` null) or per drawn shape (polygons in its box units, later ones
// over earlier ones), with what no shape covers as one more. Works off the page too.
export async function splitPicture(blob: Blob, n: DesignNode, shapes: Point[][] | null): Promise<SplitPart[]> {
  const canvas = await pictureFrom(blob, n, 4096);
  const [w, h] = [canvas.width, canvas.height];
  const pixels = canvas.getContext("2d", { willReadFrequently: true })!.getImageData(0, 0, w, h).data;
  let labels: Int32Array;
  let names: string[];
  if (!shapes) {
    const found = findIslands(pixels, w, h);
    if (found.count < 2) throw new ShownError("The picture is one piece: draw shapes to split it instead.");
    labels = found.labels;
    names = Array.from({ length: found.count }, (_, i) => `${n.name} ${i + 1}`);
  } else {
    const closed = shapes.filter((s) => s.length >= 3);
    if (!closed.length) throw new ShownError("Draw a shape over the picture first.");
    labels = new Int32Array(w * h).fill(-1);
    const shape = new OffscreenCanvas(w, h);
    const sctx = shape.getContext("2d", { willReadFrequently: true })!;
    const [sx, sy] = [w / n.width, h / n.height];
    closed.forEach((points, k) => {
      sctx.clearRect(0, 0, w, h);
      sctx.beginPath();
      points.forEach((p, i) => (i ? sctx.lineTo(p.x * sx, p.y * sy) : sctx.moveTo(p.x * sx, p.y * sy)));
      sctx.closePath();
      sctx.fill();
      const inside = sctx.getImageData(0, 0, w, h).data;
      for (let i = 0; i < labels.length; i++) if (inside[i * 4 + 3] > 127 && pixels[i * 4 + 3] > solidAlpha) labels[i] = k;
    });
    names = closed.map((_, i) => `${n.name} ${i + 1}`);
    let rest = false;
    for (let i = 0; i < labels.length; i++)
      if (labels[i] < 0 && pixels[i * 4 + 3] > solidAlpha) {
        labels[i] = closed.length;
        rest = true;
      }
    if (rest) names.push(`${n.name} rest`);
  }
  const boxes = names.map(() => ({ x0: w, y0: h, x1: -1, y1: -1, sx: 0, sy: 0, count: 0 }));
  for (let i = 0; i < labels.length; i++) {
    const b = boxes[labels[i]];
    if (!b) continue;
    const [x, y] = [i % w, Math.floor(i / w)];
    b.x0 = Math.min(b.x0, x);
    b.y0 = Math.min(b.y0, y);
    b.x1 = Math.max(b.x1, x + 1);
    b.y1 = Math.max(b.y1, y + 1);
    b.sx += x;
    b.sy += y;
    b.count++;
  }
  const parts: SplitPart[] = [];
  for (let k = 0; k < names.length; k++) {
    const b = boxes[k];
    if (!b.count) continue;
    const out = new OffscreenCanvas(b.x1 - b.x0, b.y1 - b.y0);
    const octx = out.getContext("2d")!;
    const image = octx.createImageData(out.width, out.height);
    for (let y = b.y0; y < b.y1; y++)
      for (let x = b.x0; x < b.x1; x++) {
        const i = y * w + x;
        if (labels[i] === k) image.data.set(pixels.subarray(i * 4, i * 4 + 4), ((y - b.y0) * out.width + (x - b.x0)) * 4);
      }
    octx.putImageData(image, 0, 0);
    parts.push({
      name: names[k], png: await out.convertToBlob({ type: "image/png" }),
      box: { x: (b.x0 / w) * n.width, y: (b.y0 / h) * n.height, width: (out.width / w) * n.width, height: (out.height / h) * n.height },
      middle: { x: ((b.sx / b.count + 0.5) / w) * n.width, y: ((b.sy / b.count + 0.5) / h) * n.height },
    });
  }
  return parts;
}

// The bone nearest a point in a layer's box, `toLayer` taking the frame's coordinates there.
export function nearestBoneTo(rig: Rig, toLayer: Rigid, p: Point): string | null {
  const worlds = boneWorlds(rig);
  let best: string | null = null;
  let nearest = Infinity;
  for (const bone of rig.bones) {
    const world = worlds.get(bone.id)!;
    const d = distanceToSegment(p, apply(toLayer, world.origin), apply(toLayer, tailOf(world, bone.length)));
    if (d < nearest) {
      nearest = d;
      best = bone.id;
    }
  }
  return best;
}

// The new layers for a split picture, over it and each on its nearest bone when in a rig. `zAbove` is the z of the
// layer above it, if any.
export function splitNodes(n: DesignNode, parts: (SplitPart & { url: string; thumb: string | null; bone?: string })[], world: (id: number | null) => Rigid,
  rig: { rig: Rig; frame: number } | null, zAbove: number | undefined): NewNode[] {
  const parent = world(n.parentId);
  const pictureWorld = world(n.id);
  const toLayer = rig ? compose(inverse(pictureWorld), world(rig.frame)) : null;
  let z = n.z;
  return parts.map((part) => {
    z = between(z, zAbove);
    const at = compose(pictureWorld, { origin: { x: part.box.x, y: part.box.y }, angle: 0 });
    return {
      kind: "image", name: part.name, parent_id: n.parentId, z, ...boxAt(at, parent, part.box.width, part.box.height),
      props: { ...defaultProps("image"), credits: imageCredits(n), bone: part.bone ?? (rig && toLayer ? nearestBoneTo(rig.rig, toLayer, part.middle) : null) },
      url: part.url, thumb: part.thumb,
    };
  });
}

// Splits a picture layer (splitPicture) into new layers and hides it.
export async function splitImage(ed: Editor, id: number, shapes: Point[][] | null) {
  const n = ed.baseNode(id);
  if (!n || n.kind !== "image") throw new ShownError("Pick a picture to split.");
  const blob = n.url ? await ed.image(n.url) : null;
  if (!blob) throw new ShownError("This picture isn't on this device yet; wait for it to arrive.");
  const parts = await splitPicture(blob, n, shapes);
  const stored = [];
  for (const part of parts) {
    const upload = await ed.storeFile(new File([part.png], `${part.name}.png`, { type: "image/png" }));
    stored.push({ ...part, url: upload.url, thumb: upload.thumb ?? null });
  }
  const frame = rigFrameOf(ed, id);
  const rig = frame === null ? undefined : ed.baseNode(frame)?.props.rig;
  const siblings = ed.children(n.parentId);
  const above = siblings[siblings.indexOf(id) + 1];
  const nodes = splitNodes(n, stored, ed.baseWorld, frame !== null && rig?.bones.length ? { rig, frame } : null,
    above === undefined ? undefined : ed.baseNode(above)?.z);
  const ids = await ed.add(nodes, `Split ${n.name}`);
  ed.update(new Map<number, Change>([[id, { props: { ...n.props, visible: false } }]]), `Hide ${n.name}`, "hidden");
  ed.select(ids);
}

function distanceToSegment(p: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }) {
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const lengthSquared = dx * dx + dy * dy;
  const t = lengthSquared ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lengthSquared)) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

// The cells of one label grown by `by` cells, over cells that have any label (so parts never reach clear areas).
function dilate(labels: Int16Array, label: number, by: number): Uint8Array {
  const out = new Uint8Array(labels.length);
  for (let i = 0; i < labels.length; i++) {
    if (labels[i] !== label) continue;
    const [cx, cy] = [i % maskSide, Math.floor(i / maskSide)];
    for (let y = Math.max(0, cy - by); y <= Math.min(maskSide - 1, cy + by); y++)
      for (let x = Math.max(0, cx - by); x <= Math.min(maskSide - 1, cx + by); x++) {
        const j = y * maskSide + x;
        if (labels[j] >= 0) out[j] = 1;
      }
  }
  return out;
}

