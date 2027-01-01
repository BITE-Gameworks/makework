// Agent skills of paint channels. Positions and sizes are pixels of the picture, from its top left corner.
import { findChannel, rowsOfChannels } from "../../../agents/skillKit";
import { imageForModel } from "../../../agents/images";
import { contentBlob, ensureContent, refHash } from "../../../core/content";
import { prepareUpload } from "../../../core/files";
import { linkUrl } from "../../../core/links";
import { Changes } from "../../batch";
import type { AgentIndexer, AgentSkill, BotContext, ImageEffect } from "../../types";
import { creditValues, creditsOf, layerCredits } from "./credits";
import { addLayer, addProject, setFile, setImage, setLayer, tables } from "./data";
import { importedSize, isObject, loadProject, pixelSize, toFile, toLayer, type Layer, type PaintFile } from "./model";
import type { PaintContent } from "./content";
import { localCutout, cutoutMask } from "../../../core/ai/cutout";
import { roleModel } from "../../../core/ai";
import type { ImageProgress } from "../../../core/imageGen";
import { sampledWith } from "../generate/sampling";
import { familySide, generationSize } from "../../../core/imageSizes";
import { promptStyleOf } from "../../../core/promptStyles";
import { mergeCredits } from "../../../core/credits";
import { photoCredit, photoName } from "../../../core/photoCredit";
import { photoFitHelp, photoFitOf, usePhoto } from "../../../agents/skillsPhotos";
import { photoBox } from "../../../ui/photoFit";
import { withoutBackground, type BackgroundRemoval } from "./background";
import { generatingKey, maskUrl, placedResult, regionUrl, sharedStep, shareKey, workRegion } from "./generate";
import { apart, inOrder, siblingsIn } from "./layerTree";
import { loadImage } from "../canvas/loadImage";
import { resample, resamplers } from "./resample";
import { layerCanvases, splitCredits } from "./layerSplit";
import { clearBackdrop, makesTransparency, transparentPlan } from "./transparent";
import { kindOf } from "./objects";
import { PaintDoc, clampRegion, drawShape, floodMask, makeCanvas, uploadPng, type Region } from "./raster";
import { crop } from "./selection";
import { createSlices } from "../../../core/breathe";
import { settingKind, stackedEffect } from "../media/image/effectStack";
import { effectLine } from "../media/timelineSteps";
import { effectSteps, stepInputs } from "./effectSteps";
import { drawGradient, type GradientKind } from "../media/image/gradient";
import { RetouchStroke } from "./retouch";
import { ToneStroke, toneRanges } from "./tone";
import { retouchTools } from "./tools";
import { WarpStroke, warpModes } from "./warp";

type Channel = { id: number; name: string };
const hexColor = /^#[0-9a-f]{6}$/i;
const maxShapes = 500;
const maxPixelRows = 512;

// The workspace's content as agents reach it (they run in the app, without a channel view).
const workspaceContent = (workspaceId: string): PaintContent => ({
  async read(url) {
    const hash = refHash(url);
    return hash && (await ensureContent(workspaceId, hash)) ? contentBlob(url, "image/png") : null;
  },
  async store(blob, name) {
    return (await prepareUpload(new File([blob], name, { type: "image/png" }), { workspaceId })).url;
  },
});

const pictureEffects = async (): Promise<ImageEffect[]> => (await import("../../registry")).imageEffects();

async function files(context: BotContext, channelId: number): Promise<PaintFile[]> {
  return (await context.read("paint", tables.files, { channel_id: channelId })).filter((r) => r.deleted !== true).map((r) => toFile(r as never));
}

async function pictureNamed(context: BotContext, channel: Channel, name: unknown): Promise<PaintFile> {
  const all = (await files(context, channel.id)).filter((f) => f.kind === "file");
  const wanted = String(name ?? "").trim().replace(/^#/, "").toLowerCase();
  const found = all.find((f) => String(f.id) === wanted) ?? all.find((f) => f.name.toLowerCase() === wanted);
  if (!found) throw new Error(`#${channel.name} has no picture "${name}". Its pictures: ${all.map((f) => f.name).join(", ") || "none"}.`);
  return found;
}

// The picture's layers loaded, to paint on as the bot.
async function open(context: BotContext, channel: Channel, picture: unknown) {
  const file = await pictureNamed(context, channel, picture);
  // The bot's pointer on the picture, so members see it working there.
  await context.cursor(channel.id, { x: file.width / 2, y: file.height / 2 });
  const api = context.write("paint");
  const doc = new PaintDoc(api, workspaceContent(context.workspaceId), file, () => {});
  const { layers, stored, strokes } = await loadProject(api, file.id);
  await doc.sync(file, layers, strokes, stored);
  return { file, doc, layers, api };
}

const paintable = (layers: Layer[]) => layers.filter((l) => l.kind === "layer" && !isObject(l));
const topZ = (layers: Layer[]) => (siblingsIn(layers, null).at(-1)?.z ?? 0) + 1;

async function layerFor(opened: Awaited<ReturnType<typeof open>>, name: unknown): Promise<Layer> {
  const wanted = String(name ?? "").trim().toLowerCase();
  const found = wanted ? paintable(opened.layers).find((l) => l.name.toLowerCase() === wanted) : paintable(opened.layers).reverse().find((l) => l.visible && !l.locked);
  if (found) {
    if (found.locked) throw new Error(`The layer "${found.name}" is locked.`);
    return found;
  }
  const z = topZ(opened.layers);
  const { id } = await addLayer(opened.api, opened.file.id, String(name ?? "").trim() || "Layer 1", z);
  const { layers, strokes } = await loadProject(opened.api, opened.file.id);
  await opened.doc.sync(opened.file, layers, strokes);
  opened.layers = layers;
  return layers.find((l) => l.id === id)!;
}

// A layer there already, by name; empty: the top one.
function existingLayer(opened: Awaited<ReturnType<typeof open>>, name: unknown): Layer {
  const wanted = String(name ?? "").trim().toLowerCase();
  const found = wanted ? paintable(opened.layers).find((l) => l.name.toLowerCase() === wanted) : paintable(opened.layers).at(-1);
  if (!found) throw new Error(`"${opened.file.name}" has no layer "${name}". Its layers: ${paintable(opened.layers).map((l) => l.name).join(", ") || "none"}.`);
  return found;
}

// Saves the picture flattened, for the readable folder and embeds.
async function saveImage(opened: Awaited<ReturnType<typeof open>>) {
  if (!opened.doc.complete) return;
  await setImage(opened.api, opened.file.id, await opened.doc.content.store(await opened.doc.png(true), `${opened.file.name}.png`));
}

async function canvasOf(url: string): Promise<HTMLCanvasElement> {
  const image = await loadImage(url);
  const out = makeCanvas(image.width, image.height);
  out.getContext("2d")!.drawImage(image, 0, 0);
  return out;
}

// A member's newest strokes of a layer (oldest first in `strokes`), up to the first by someone else.
export function lastOwn<T extends { authorId: number }>(strokes: T[], author: number, count: number): T[] {
  const out: T[] = [];
  for (let i = strokes.length - 1; i >= 0 && out.length < count && strokes[i]!.authorId === author; i--) out.push(strokes[i]!);
  return out;
}

const color = (value: unknown, fallback = "#000000") => {
  const text = String(value ?? "").trim();
  return hexColor.test(text) ? text : fallback;
};
const erases = (value: unknown) => /^(none|erase|transparent|clear)$/i.test(String(value ?? "").trim());
const pointsOf = (text: unknown) => {
  const numbers = (String(text ?? "").match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
  const points: { x: number; y: number }[] = [];
  for (let i = 0; i + 1 < numbers.length; i += 2) points.push({ x: numbers[i], y: numbers[i + 1] });
  return points;
};
const union = (a: Region | null, b: Region): Region => {
  if (!a) return b;
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
};

type Shape = { kind?: string; x?: number; y?: number; w?: number; h?: number; x2?: number; y2?: number; points?: string; color?: string; width?: number; filled?: boolean; tolerance?: number; opacity?: number; soft?: number; color2?: string; gradient?: string; along?: string };

const gradientKinds: GradientKind[] = ["linear", "radial", "mirror", "cone"];

// Puts a shape drawn by itself on the others: blended to a second color, see-through or with soft edges.
function putStyled(onto: CanvasRenderingContext2D, shape: CanvasRenderingContext2D, s: Shape, bounds: Region, pixel: boolean): Region {
  if (s.color2 !== undefined && !erases(s.color)) {
    const kind = gradientKinds.find((k) => k === s.gradient) ?? "linear";
    const middle = { x: bounds.x + bounds.w / 2, y: bounds.y + bounds.h / 2 };
    const usual = kind === "linear" ? [{ x: middle.x, y: bounds.y }, { x: middle.x, y: bounds.y + bounds.h }] : [middle, { x: bounds.x + bounds.w, y: middle.y }];
    const [from, to] = pointsOf(s.along).length > 1 ? pointsOf(s.along) : usual;
    const blend = makeCanvas(shape.canvas.width, shape.canvas.height);
    drawGradient(blend.getContext("2d")!, { kind, from: color(s.color), to: erases(s.color2) ? null : color(s.color2), dither: pixel }, from!, to!, { x: 0, y: 0, w: blend.width, h: blend.height });
    shape.globalCompositeOperation = "source-in";
    shape.drawImage(blend, 0, 0);
  }
  const soft = pixel ? 0 : Math.min(200, Math.max(0, Number(s.soft) || 0));
  onto.save();
  onto.globalAlpha = Math.min(1, Math.max(0, Number(s.opacity ?? 1)));
  if (soft) onto.filter = `blur(${soft}px)`;
  onto.drawImage(shape.canvas, 0, 0);
  onto.restore();
  const margin = Math.ceil(soft * 3);
  return { x: bounds.x - margin, y: bounds.y - margin, w: bounds.w + margin * 2, h: bounds.h + margin * 2 };
}

// The strokes of a retouch: points as "10,10 90,40", several strokes apart by ";".
export function retouchStrokes(text: unknown): { x: number; y: number }[][] {
  const strokes = String(text ?? "").split(";").map(pointsOf).filter((s) => s.length);
  if (!strokes.length || strokes.flat().length > maxShapes) throw new Error(`points needs 1 to ${maxShapes} points, like "10,10 90,40; 20,60 80,60".`);
  return strokes;
}

// Draws the shapes on two buffers, one to paint and one to erase with, and returns their bounds.
function drawShapes(doc: PaintDoc, layer: Layer, shapes: Shape[], pixel: boolean) {
  const paint = makeCanvas(doc.w, doc.h);
  const erase = makeCanvas(doc.w, doc.h);
  let painted: Region | null = null;
  let erased: Region | null = null;
  for (const s of shapes) {
    const clearing = erases(s.color);
    const onto = (clearing ? erase : paint).getContext("2d")!;
    const styled = s.color2 !== undefined || s.opacity !== undefined || s.soft !== undefined;
    const target = styled ? makeCanvas(doc.w, doc.h).getContext("2d")! : onto;
    const fillColor = clearing ? "#000000" : color(s.color);
    const width = Math.max(1, Number(s.width) || 1);
    const kind = String(s.kind ?? "rect").toLowerCase();
    let r: Region;
    if (kind === "rect" || kind === "ellipse") {
      const a = { x: Number(s.x) || 0, y: Number(s.y) || 0 };
      const b = { x: a.x + (Number(s.w) || 1), y: a.y + (Number(s.h) || 1) };
      r = drawShape(target, kind, a, b, { color: fillColor, fill: s.filled !== false, outline: s.filled === false, width, pixel });
    } else if (kind === "line") {
      const a = { x: Number(s.x) || 0, y: Number(s.y) || 0 };
      const b = { x: Number(s.x2) || 0, y: Number(s.y2) || 0 };
      r = drawShape(target, "line", a, b, { color: fillColor, fill: false, outline: true, width, pixel });
    } else if (kind === "path" || kind === "polygon") {
      const points = pointsOf(s.points);
      if (points.length < 2) throw new Error(`A ${kind} needs points written like "10,10 90,10 50,80".`);
      const path = new Path2D();
      points.forEach((p, i) => (i ? path.lineTo(p.x, p.y) : path.moveTo(p.x, p.y)));
      target.save();
      target.fillStyle = target.strokeStyle = fillColor;
      target.lineWidth = width;
      target.lineCap = target.lineJoin = "round";
      if (kind === "polygon") {
        path.closePath();
        if (s.filled !== false) target.fill(path);
        else target.stroke(path);
      } else target.stroke(path);
      target.restore();
      const xs = points.map((p) => p.x);
      const ys = points.map((p) => p.y);
      r = { x: Math.min(...xs) - width, y: Math.min(...ys) - width, w: Math.max(...xs) - Math.min(...xs) + width * 2, h: Math.max(...ys) - Math.min(...ys) + width * 2 };
    } else if (kind === "fill") {
      const source = doc.pixels(layer.id);
      if (!source) continue;
      const data = source.getContext("2d")!.getImageData(0, 0, doc.w, doc.h).data;
      const found = floodMask(data, doc.w, doc.h, Math.floor(Number(s.x) || 0), Math.floor(Number(s.y) || 0), Number(s.tolerance) || 0, true);
      if (!found) continue;
      target.fillStyle = fillColor;
      for (let y = found.bounds.y; y < found.bounds.y + found.bounds.h; y++)
        for (let x = found.bounds.x; x < found.bounds.x + found.bounds.w; x++) if (found.mask[y * doc.w + x]) target.fillRect(x, y, 1, 1);
      r = found.bounds;
    } else throw new Error(`Unknown shape kind "${kind}": use rect, ellipse, line, path, polygon or fill.`);
    if (styled) r = putStyled(onto, target, s, r, pixel);
    if (clearing) erased = union(erased, r);
    else painted = union(painted, r);
  }
  return { paint, erase, painted, erased };
}

type PictureSize = Pick<PaintFile, "width" | "height" | "scale">;

export function layerCopy(args: Record<string, string | number>, source: PictureSize, target?: PictureSize) {
  const { w, h } = pixelSize(source);
  const x = Number(args.x ?? 0);
  const y = Number(args.y ?? 0);
  const span = (value: number, remaining: number) => value === 0 ? remaining : value;
  const width = span(Number(args.width ?? 0), w - x);
  const height = span(Number(args.height ?? 0), h - y);
  const at = { x: Number(args.to_x ?? 0), y: Number(args.to_y ?? 0) };
  if (![x, y, width, height, at.x, at.y].every(Number.isSafeInteger))
    throw new Error("Use whole pixels for the region and its destination.");
  if (x < 0 || y < 0 || width <= 0 || height <= 0 || x + width > w || y + height > h)
    throw new Error(`The region must fit inside the ${w}x${h} picture.`);
  const region = { x, y, w: width, h: height };
  if (!target) {
    if (at.x || at.y) throw new Error("A new picture fits the crop. Use to_x and to_y with an existing picture.");
    return { region, at, cut: false };
  }
  const size = pixelSize(target);
  const visible = clampRegion({ ...region, ...at }, size.w, size.h);
  if (!visible) throw new Error(`The copy lies outside the ${size.w}x${size.h} destination.`);
  return { region, at, cut: visible.w !== width || visible.h !== height };
}

export const paintSkills: AgentSkill[] = [{
  name: "paint_list",
  description: "Lists the pictures of an Image channel (type paint) with their folders, pixel sizes and layers.",
  args: { channel: "string" },
  permissions: ["read:paint"], channelType: "paint",
  async run(context, args) {
    const channel = await findChannel(context, String(args.channel), "paint");
    const all = await files(context, channel.id);
    if (!all.length) return `#${channel.name} has no pictures.`;
    const byId = new Map(all.map((f) => [f.id, f]));
    const path = (f: PaintFile): string => (f.parentId !== null && byId.has(f.parentId) ? `${path(byId.get(f.parentId)!)}/` : "") + f.name;
    const layers = await context.read("paint", tables.layers, { channel_id: channel.id });
    return all.filter((f) => f.kind === "file").map((f) => {
      const { w, h } = pixelSize(f);
      const names = inOrder(apart(layers.filter((l) => Number(l.file_id) === f.id && l.deleted !== true).map((l) => toLayer(l as Parameters<typeof toLayer>[0]))).shown).filter((l) => l.kind !== "mask")
        .map((l) => (l.kind === "group" ? `${l.name} (group of those before it)` : isObject(l) ? `${l.name} (${kindOf(l.object)}, not for painting on)` : l.name));
      return `"${path(f)}" ${w}x${h} pixels${f.pixelArt ? ", pixel art" : ""}${f.background ? `, background ${f.background}` : ", transparent"}; layers bottom to top: ${names.join(", ")}`;
    }).join("\n");
  },
}, {
  name: "paint_new",
  description: "Adds a picture to an Image channel (type paint). width and height are pixels; pixel_art 1 for hard pixels (sprites, icons: keep them small, like 16 to 64); background is like #ffffff, or empty for transparent.",
  args: { channel: "string", name: "string", width: "number", height: "number", pixel_art: "number", background: "string" },
  permissions: ["read:paint", "write:paint"], channelType: "paint",
  async run(context, args) {
    const channel = await findChannel(context, String(args.channel), "paint");
    const w = Math.min(4096, Math.max(1, Math.round(Number(args.width) || 512)));
    const h = Math.min(4096, Math.max(1, Math.round(Number(args.height) || 512)));
    const pixelArt = Number(args.pixel_art) === 1;
    const size = pixelArt ? importedSize(w, h) : { width: w, height: h, scale: 1 };
    const name = String(args.name ?? "").trim() || "Picture";
    await addProject(context.write("paint"), channel.id, {
      parentId: null, name, width: size.width, height: size.height, scale: size.scale, pixelArt,
      background: hexColor.test(String(args.background ?? "").trim()) ? String(args.background).trim() : "",
    });
    return `Added the picture "${name}" (${w}x${h} pixels) to #${channel.name}.`;
  },
}, {
  name: "paint_draw",
  description: "Paints shapes on a picture's layer (layer empty: the top layer; a new name adds that layer). shapes is a JSON list, each one of: {\"kind\":\"rect\"|\"ellipse\",\"x\",\"y\",\"w\",\"h\"}, {\"kind\":\"line\",\"x\",\"y\",\"x2\",\"y2\"}, {\"kind\":\"path\"|\"polygon\",\"points\":\"10,10 90,10 50,80\"}, {\"kind\":\"fill\",\"x\",\"y\",\"tolerance\"} (flood fill), with \"color\" (#rrggbb, or \"erase\" to clear), \"width\" (line width) and \"filled\" (false for outlines). "
    + "For shading, any of them also takes \"opacity\" (0 to 1), \"soft\" (blurs its edges by so many pixels) and \"color2\" (blends to it, or to nothing with \"none\"; \"gradient\" is linear, radial, mirror or cone, \"along\" is \"x,y x,y\", from the first color to the second). "
    + "Later shapes go on top. paint_retouch smudges, blurs, lightens and darkens what is painted.",
  args: { channel: "string", picture: "string", layer: "string", shapes: "string" },
  permissions: ["read:paint", "write:paint"], channelType: "paint",
  async run(context, args) {
    const channel = await findChannel(context, String(args.channel), "paint");
    let shapes: Shape[];
    try {
      shapes = JSON.parse(String(args.shapes)) as Shape[];
    } catch {
      throw new Error("shapes must be a JSON list of shapes.");
    }
    if (!Array.isArray(shapes) || !shapes.length || shapes.length > maxShapes) throw new Error(`shapes must list 1 to ${maxShapes} shapes.`);
    const opened = await open(context, channel, args.picture);
    const layer = await layerFor(opened, args.layer);
    const { paint, erase, painted, erased } = drawShapes(opened.doc, layer, shapes, opened.file.pixelArt);
    if (erased) await opened.doc.commit(layer.id, erase, erased, "erase", 1, false);
    if (painted) await opened.doc.commit(layer.id, paint, painted, "over", 1, layer.alphaLock);
    await saveImage(opened);
    return `Painted ${shapes.length} shapes on "${layer.name}" of "${opened.file.name}" in #${channel.name}.`;
  },
}, {
  name: "paint_retouch",
  description: "Works on what is painted on a picture's layer (layer empty: the top one) with a round brush, as members do with the toolbar. tool: smudge (drags colors along the stroke, "
    + "to blend them), blur, sharpen, dodge (lightens), burn (darkens), clone (copies from another spot), heal (covers a flaw with another spot, matched to its surroundings), or warp. "
    + "points is the brush's path like \"10,10 90,40\", several strokes apart by \";\". size is the brush's width in pixels (40 by default), strength 0 to 1 (0.5). "
    + "from is \"x,y\", where clone and heal copy from for the first point. mode: for warp push (default), grow, shrink, left or right (twirls; repeat a point for more), "
    + "for dodge and burn midtones (default), shadows or highlights. Look at the result with paint_look; paint_undo takes it back.",
  args: { channel: "string", picture: "string", layer: "string", tool: "string", points: "string", size: "number", strength: "number", from: "string", mode: "string" },
  permissions: ["read:paint", "write:paint"], channelType: "paint",
  async run(context, args) {
    const channel = await findChannel(context, String(args.channel), "paint");
    const wanted = String(args.tool ?? "").trim().toLowerCase();
    const tool = retouchTools.find((t) => t === wanted);
    if (!tool) throw new Error(`tool is one of: ${retouchTools.join(", ")}.`);
    const strokes = retouchStrokes(args.points);
    const size = Math.min(1000, Math.max(1, Number(args.size) || 40));
    const strength = Math.min(1, Math.max(0.01, Number(args.strength) || 0.5));
    const mode = String(args.mode ?? "").trim().toLowerCase();
    const opened = await open(context, channel, args.picture);
    const { doc, file } = opened;
    const layer = existingLayer(opened, args.layer);
    if (layer.locked) throw new Error(`The layer "${layer.name}" is locked.`);
    const before = doc.pixels(layer.id);
    if (!before) throw new Error(`"${layer.name}" has nothing painted on it yet.`);
    const [from] = pointsOf(args.from);
    if ((tool === "clone" || tool === "heal") && !from) throw new Error(`Say where to copy from in from, like "120,80".`);
    let pixels = before;
    let changed: Region | null = null;
    for (const points of strokes) {
      const work = makeCanvas(doc.w, doc.h);
      work.getContext("2d")!.drawImage(pixels, 0, 0);
      const first = strokes[0]![0]!;
      const source = tool === "clone" || tool === "heal" ? { pixels: before, dx: Math.round(from!.x - first.x), dy: Math.round(from!.y - first.y) } : null;
      const stroke = tool === "warp" ? new WarpStroke(pixels, { mode: warpModes.find((m) => m.value === mode)?.value ?? "push", size, strength, smooth: !file.pixelArt })
        : tool === "dodge" || tool === "burn" || tool === "sharpen"
          ? new ToneStroke(pixels, tool, { range: toneRanges.find((r) => r.value === mode)?.value ?? "midtones", keepColor: true, detail: 2, size, strength, pressure: false, hard: file.pixelArt })
          : new RetouchStroke(work, tool, size, strength, false, source, tool === "clone" && file.pixelArt);
      for (const p of points) {
        stroke.add({ ...p, pressure: 1 });
        if (stroke instanceof WarpStroke) stroke.hold();
      }
      if (stroke instanceof RetouchStroke) stroke.finish(pixels);
      if (stroke.dirty) changed = union(changed, stroke.dirty);
      pixels = stroke.work;
    }
    const region = changed && clampRegion(changed, doc.w, doc.h);
    if (!region) throw new Error(`Those points lie outside the ${doc.w}x${doc.h} picture.`);
    await doc.replace(layer.id, crop(pixels, region), region);
    await saveImage(opened);
    return `Used ${tool} on "${layer.name}" of "${file.name}" in #${channel.name}.`;
  },
}, {
  name: "paint_effects",
  description: "Lists the picture effects for paint_effect, with their settings, ranges and usual values: making a texture seamless, blurs, noise, color grading, normal maps and more. query narrows it down.",
  args: { query: "string" },
  permissions: ["read:paint"], channelType: "paint", lookup: true,
  async run(_context, args) {
    const wanted = String(args.query ?? "").trim().toLowerCase();
    const shown = (await pictureEffects()).filter((e) => `${e.label} ${e.category ?? ""}`.toLowerCase().includes(wanted));
    const options = (e: ImageEffect) => (e.parameters ?? []).flatMap((p) => (p.type === "choice" ? [`${p.key} is ${p.options.join(", ")}`] : [])).join("; ");
    return shown.map((e) => `${effectLine(e.label, settingKind(e).parameters)}${options(e) && ` [${options(e)}]`}`).join("\n") || `No effect matches "${wanted}".`;
  },
}, {
  name: "paint_effect",
  description: "Applies effects to a picture's layer (layer empty: the top one), in order. effects is a JSON list like [{\"effect\":\"Make seamless\",\"values\":{\"blend\":25}}]; settings left out keep their usual values. "
    + "paint_effects lists them. A setting that takes a layer gets its name, one that takes a palette gets colors like \"#102030, #ffcc00\". Look at the result with paint_look; paint_undo takes it back.",
  args: { channel: "string", picture: "string", layer: "string", effects: "string" },
  permissions: ["read:paint", "write:paint"], channelType: "paint",
  async run(context, args, env) {
    const channel = await findChannel(context, String(args.channel), "paint");
    const opened = await open(context, channel, args.picture);
    const { doc, file } = opened;
    const layer = existingLayer(opened, args.layer);
    if (layer.locked) throw new Error(`The layer "${layer.name}" is locked.`);
    const steps = effectSteps(args.effects, await pictureEffects(), paintable(opened.layers));
    const pixelsOf = (id: number) => {
      const canvas = doc.pixels(id);
      if (!canvas) throw new Error(`"${opened.layers.find((l) => l.id === id)?.name ?? "That layer"}" has nothing painted on it yet.`);
      return canvas.getContext("2d")!.getImageData(0, 0, doc.w, doc.h);
    };
    const image = pixelsOf(layer.id);
    const slices = createSlices();
    const work = stackedEffect(steps, (step) => stepInputs(step, pixelsOf))!.previewSteps!(image, 1);
    while (!work.next().done) {
      env.signal?.throwIfAborted();
      if (slices.due()) await slices.rest();
    }
    const changed = makeCanvas(doc.w, doc.h);
    changed.getContext("2d")!.putImageData(image, 0, 0);
    await doc.replace(layer.id, changed, { x: 0, y: 0 });
    await saveImage(opened);
    return `Applied ${steps.map((s) => s.effect.label).join(", ")} to "${layer.name}" of "${file.name}" in #${channel.name}.`;
  },
}, {
  name: "paint_pixels",
  description: "Sets pixels of a picture's layer, for pixel art: rows is the image as lines of characters (one per pixel, \".\" leaves a pixel as it is, \" \" too), palette a JSON object from characters to colors like {\"k\":\"#000000\",\"r\":\"#e04040\",\"x\":\"erase\"}. x and y are where the top left character goes.",
  args: { channel: "string", picture: "string", layer: "string", x: "number", y: "number", rows: "string", palette: "string" },
  permissions: ["read:paint", "write:paint"], channelType: "paint",
  async run(context, args) {
    const channel = await findChannel(context, String(args.channel), "paint");
    let palette: Record<string, string>;
    try {
      palette = JSON.parse(String(args.palette)) as Record<string, string>;
    } catch {
      throw new Error("palette must be a JSON object from characters to colors.");
    }
    const rows = String(args.rows ?? "").split(/\r?\n/).slice(0, maxPixelRows);
    const opened = await open(context, channel, args.picture);
    const layer = await layerFor(opened, args.layer);
    const x0 = Math.round(Number(args.x) || 0);
    const y0 = Math.round(Number(args.y) || 0);
    const paint = makeCanvas(opened.doc.w, opened.doc.h);
    const erase = makeCanvas(opened.doc.w, opened.doc.h);
    const pc = paint.getContext("2d")!;
    const ec = erase.getContext("2d")!;
    let painted: Region | null = null;
    let erased: Region | null = null;
    const unknown = new Set<string>();
    rows.forEach((row, dy) => [...row].forEach((ch, dx) => {
      if (ch === "." || ch === " ") return;
      const value = palette[ch];
      if (value === undefined) return void unknown.add(ch);
      const at = { x: x0 + dx, y: y0 + dy, w: 1, h: 1 };
      if (erases(value)) {
        ec.fillRect(at.x, at.y, 1, 1);
        erased = union(erased, at);
      } else {
        pc.fillStyle = color(value);
        pc.fillRect(at.x, at.y, 1, 1);
        painted = union(painted, at);
      }
    }));
    if (unknown.size) throw new Error(`These characters aren't in the palette: ${[...unknown].join(" ")}.`);
    if (erased) await opened.doc.commit(layer.id, erase, erased, "erase", 1, false);
    if (painted) await opened.doc.commit(layer.id, paint, painted, "over", 1, layer.alphaLock);
    await saveImage(opened);
    return `Set the pixels on "${layer.name}" of "${opened.file.name}" in #${channel.name}.`;
  },
}, {
  name: "paint_undo",
  description: "Takes back your own last changes to a picture's layer (layer empty: the top layer), newest first: count of them, 1 by "
    + "default. Only while nobody painted on the layer after you. A paint_draw that both paints and erases is two changes.",
  args: { channel: "string", picture: "string", layer: "string", count: "number" },
  permissions: ["read:paint", "write:paint"], channelType: "paint",
  async run(context, args) {
    const channel = await findChannel(context, String(args.channel), "paint");
    const opened = await open(context, channel, args.picture);
    const layer = existingLayer(opened, args.layer);
    if (layer.locked) throw new Error(`The layer "${layer.name}" is locked.`);
    const strokes = (await loadProject(opened.api, opened.file.id)).strokes.filter((s) => s.layerId === layer.id);
    const mine = lastOwn(strokes, context.bot.id, Math.max(1, Math.round(Number(args.count) || 1)));
    if (!mine.length) {
      throw new Error(strokes.length ? `Someone else painted on "${layer.name}" after you, so your changes can't be taken back.`
        : `"${layer.name}" has no changes to take back (older ones are merged into it).`);
    }
    const changes = new Changes();
    for (const s of mine) changes.delete(tables.strokes, { id: s.id });
    await changes.send(opened.api);
    // Painted again from what is left, for the saved picture.
    await saveImage(await open(context, channel, opened.file.id));
    return `Took back ${mine.length} change${mine.length === 1 ? "" : "s"} on "${layer.name}" of "${opened.file.name}" in #${channel.name}.`;
  },
}, {
  name: "paint_copy_layer",
  description: "Copies a layer (default top) to another picture in this channel. Set `to` to the destination picture and `name` to rename the copy. "
    + "Crop from x,y with width,height in pixels from the top left (defaults 0,0 and to the edges). A new picture fits the crop. "
    + "In an existing picture, place it at to_x,to_y (default 0,0), clipped at the edges. To put a repaint back, use the original x,y as to_x,to_y.",
  args: { channel: "string", picture: "string", layer: "string", to: "string", name: "string",
    x: "number", y: "number", width: "number", height: "number", to_x: "number", to_y: "number" },
  permissions: ["read:paint", "write:paint"], channelType: "paint",
  async run(context, args) {
    const channel = await findChannel(context, String(args.channel), "paint");
    const to = String(args.to ?? "").trim();
    if (!to) throw new Error("Say which picture to copy it to in to.");
    const opened = await open(context, channel, args.picture);
    const layer = existingLayer(opened, args.layer);
    const pixels = opened.doc.pixels(layer.id);
    if (!pixels) throw new Error(`The layer "${layer.name}" has no pixels yet.`);
    const name = String(args.name ?? "").trim() || layer.name;
    const all = (await files(context, channel.id)).filter((f) => f.kind === "file");
    const target = all.find((f) => String(f.id) === to.replace(/^#/, "")) ?? all.find((f) => f.name.toLowerCase() === to.toLowerCase());
    const { region, at, cut } = layerCopy(args, opened.file, target);
    const copy = region.w === pixels.width && region.h === pixels.height ? pixels : crop(pixels, region);
    if (!target) {
      const { scale, pixelArt, parentId } = opened.file;
      const width = region.w === pixels.width ? opened.file.width : region.w / scale;
      const height = region.h === pixels.height ? opened.file.height : region.h / scale;
      const hash = await uploadPng(copy, `${name}.png`, opened.doc.content);
      const added = await addProject(opened.api, channel.id, { parentId, name: to, width, height, scale, pixelArt, background: "", hash, ...creditValues(layerCredits(layer)) });
      await setLayer(opened.api, added.layer_id, { name });
      return `Copied "${layer.name}" to the new picture "${to}" in #${channel.name}.`;
    }
    const there = await open(context, channel, target.id);
    const { id } = await addLayer(there.api, target.id, name, topZ(there.layers), undefined, creditValues(layerCredits(layer)));
    const { layers, strokes } = await loadProject(there.api, target.id);
    await there.doc.sync(there.file, layers, strokes);
    await there.doc.replace(id, copy, at);
    await saveImage(there);
    return `Copied "${layer.name}" to "${target.name}" in #${channel.name} at ${at.x},${at.y}${cut ? " (what didn't fit was cut off)" : ""}.`;
  },
}, {
  name: "paint_upscale",
  description: "Makes a larger copy of a picture as a new picture. method: an AI upscaler's id (paint_models; Real-ESRGAN on an AI "
    + `Node), or without AI ${resamplers.map((r) => `${r.value} (${r.label})`).join(", ")}. Empty: scale2x for pixel art, else lanczos. `
    + "scale is 2 (default) to 4. name is the new picture's name.",
  args: { channel: "string", picture: "string", method: "string", scale: "number", name: "string" },
  permissions: ["read:paint", "write:paint"], channelType: "paint",
  async run(context, args) {
    const channel = await findChannel(context, String(args.channel), "paint");
    const opened = await open(context, channel, args.picture);
    const { w, h } = opened.doc;
    const { file } = opened;
    const scale = Math.min(4, Math.max(2, Math.round(Number(args.scale) || 2)));
    const wanted = String(args.method ?? "").trim() || (file.pixelArt ? "scale2x" : "lanczos");
    const plain = resamplers.find((r) => r.value === wanted.toLowerCase());
    // Kept clear where the picture is, except by AI upscalers, which take colors only.
    const source = makeCanvas(w, h);
    opened.doc.composite(source.getContext("2d")!, null, !plain);
    let large: HTMLCanvasElement;
    if (plain) large = resample(source, w * scale, h * scale, plain.value);
    else {
      const url = await showingProgress(context, channel, file.id, (onProgress) =>
        context.aiUpscale({ image: source.toDataURL("image/png"), model: wanted }, undefined, onProgress));
      large = resample(await canvasOf(url), w * scale, h * scale, "lanczos");
    }
    const blob = await new Promise<Blob | null>((resolve) => large.toBlob(resolve, "image/png"));
    if (!blob) throw new Error("The picture couldn't be saved.");
    const name = String(args.name ?? "").trim() || `${file.name} x${scale}`;
    await addProject(opened.api, channel.id, {
      parentId: file.parentId, name, width: (w * scale) / file.scale, height: (h * scale) / file.scale, scale: file.scale, pixelArt: file.pixelArt,
      background: plain ? file.background : "", hash: await opened.doc.content.store(blob, `${name}.png`), ...creditValues(creditsOf(opened.layers)),
    });
    return `Made "${name}" (${w * scale}x${h * scale}) in #${channel.name} with ${plain ? plain.label : wanted}.`;
  },
}, {
  name: "paint_split_layers",
  description: "Takes a picture of one drawn character apart into layers (hair, face, eyes, mouth, clothes and so on), with what each part hid painted in, for "
    + "rigs and animation. Needs an AI Node with See-through (paint_models lists it) and takes a few minutes. Makes a new picture with the layers; name is its name.",
  args: { channel: "string", picture: "string", name: "string", seed: "number" },
  permissions: ["read:paint", "write:paint"], channelType: "paint", ai: "image",
  async run(context, args) {
    const channel = await findChannel(context, String(args.channel), "paint");
    const opened = await open(context, channel, args.picture);
    const { w, h } = opened.doc;
    const { file } = opened;
    const source = makeCanvas(w, h);
    opened.doc.composite(source.getContext("2d")!, null, true);
    const split = await showingProgress(context, channel, file.id, (onProgress) =>
      context.aiLayers({ image: source.toDataURL("image/png"), ...(args.seed === undefined || args.seed === "" ? {} : { seed: Number(args.seed) }) }, undefined, onProgress));
    const parts = await layerCanvases(split, w, h);
    const name = String(args.name ?? "").trim() || `${file.name} layers`;
    const credits = creditValues(mergeCredits(creditsOf(opened.layers), splitCredits));
    const upload = (part: (typeof parts)[number]) => uploadPng(part.pixels, `${part.name}.png`, opened.doc.content);
    const [first, ...others] = parts;
    const added = await addProject(opened.api, channel.id, {
      parentId: file.parentId, name, width: file.width, height: file.height, scale: file.scale, pixelArt: file.pixelArt, background: "", hash: await upload(first!), ...credits,
    });
    await setLayer(opened.api, added.layer_id, { name: first!.name });
    for (const [i, part] of others.entries()) await addLayer(opened.api, added.id, part.name, i + 2, await upload(part), credits);
    await saveImage(await open(context, channel, String(added.id)));
    return `Made "${name}" in #${channel.name} with ${parts.length} layers, bottom to top: ${parts.map((p) => p.name).join(", ")}.`;
  },
}, {
  name: "paint_look",
  description: "Shows you a picture of an Image channel (type paint) as it looks now, to check what was painted.",
  args: { channel: "string", picture: "string" },
  permissions: ["read:paint"], channelType: "paint", sees: true,
  async run(context, args, env) {
    const channel = await findChannel(context, String(args.channel), "paint");
    const opened = await open(context, channel, args.picture);
    const url = URL.createObjectURL(await opened.doc.png(true));
    try {
      const { w, h } = pixelSize(opened.file);
      return { text: `"${opened.file.name}" in #${channel.name}, ${w}x${h} pixels.`, images: [await imageForModel(url, "image/png", null, env.imageSide)] };
    } finally {
      URL.revokeObjectURL(url);
    }
  },
}, {
  name: "paint_show_in_chat",
  description: "Shows a picture in your answer (a live embed that follows later painting). The picture is added to your answer for you; do not write a link yourself.",
  args: { channel: "string", picture: "string" },
  permissions: ["read:paint"], channelType: "paint",
  async run(context, args) {
    const channel = await findChannel(context, String(args.channel), "paint");
    const file = await pictureNamed(context, channel, args.picture);
    const url = linkUrl({ workspaceId: context.workspaceId, channelId: channel.id, target: { kind: "export", id: file.id } });
    return { text: `"${file.name}" from #${channel.name} is shown in the answer. That is all: reply now to finish.`, embeds: [`![${file.name.replace(/[[\]]/g, "")}](${url})`] };
  },
}];


// Shows members how far a job is in the picture while `work` runs.
async function showingProgress<T>(context: BotContext, channel: Channel, fileId: number, work: (onProgress: (p: ImageProgress) => void) => Promise<T>): Promise<T> {
  context.mark(channel.id, generatingKey, fileId);
  let shown: number | null = null;
  try {
    return await work((p) => {
      const share = sharedStep(p);
      if (share !== shown) context.mark(channel.id, shareKey, (shown = share));
    });
  } finally {
    context.mark(channel.id, shareKey, null);
    context.mark(channel.id, generatingKey, null);
  }
}

async function cutOut(opened: Awaited<ReturnType<typeof open>>, layer: Layer, how: BackgroundRemoval) {
  const pixels = opened.doc.pixels(layer.id);
  if (!pixels) throw new Error(`The layer "${layer.name}" has no pixels yet.`);
  const { canvas } = await withoutBackground(pixels, how, cutoutMask);
  await opened.doc.replace(layer.id, canvas, { x: 0, y: 0 });
}

async function photoCanvas(file: File): Promise<HTMLCanvasElement> {
  const url = URL.createObjectURL(file);
  try {
    return await canvasOf(url);
  } finally {
    URL.revokeObjectURL(url);
  }
}

export const paintPhotoSkills: AgentSkill[] = [{
  name: "paint_add_photo",
  description: "Adds a photo found with photos_search to an Image channel (type paint): as a new layer of a picture (`as` layer, the default), "
    + `placed by fit (default contain), or as a new picture of its own size (\`as\` picture). ${photoFitHelp}. `
    + "The layer or picture is named with the photographer's credit; keep it.",
  args: { channel: "string", photo: "string", as: "string", picture: "string", fit: "string" },
  permissions: ["read:paint", "write:paint", "web"], channelType: "paint",
  async run(context, args) {
    const channel = await findChannel(context, String(args.channel), "paint");
    const asPicture = String(args.as ?? "").trim().toLowerCase() === "picture";
    const opened = asPicture ? null : await open(context, channel, args.picture);
    const { picture, file } = await usePhoto(args.photo);
    const photo = await photoCanvas(file);
    const name = photoName(picture);
    if (!opened) {
      const api = context.write("paint");
      const hash = await uploadPng(photo, `${picture.id}.png`, workspaceContent(context.workspaceId));
      const all = await files(context, channel.id);
      const free = (n: string) => !all.some((f) => f.parentId === null && f.name.toLowerCase() === n.toLowerCase());
      const base = name.replace(/[\\/]+/g, "-").slice(0, 74);
      let fileName = base;
      for (let i = 2; !free(fileName); i++) fileName = `${base} (${i})`;
      const { layer_id } = await addProject(api, channel.id, {
        parentId: null, name: fileName, width: photo.width, height: photo.height, scale: 1, pixelArt: false, background: "", hash, ...creditValues([photoCredit(picture)]),
      });
      await setLayer(api, layer_id, { name: name.slice(0, 80) });
      return `Added the picture "${fileName}" (${photo.width}x${photo.height} pixels) to #${channel.name}.`;
    }
    const { w, h } = opened.doc;
    const box = photoBox(photoFitOf(args.fit, "contain"), w, h, photo.width, photo.height);
    const pixels = makeCanvas(w, h);
    pixels.getContext("2d")!.drawImage(photo, box.x, box.y, box.w, box.h);
    const z = topZ(opened.layers);
    const { id } = await addLayer(opened.api, opened.file.id, name.slice(0, 80), z, undefined, creditValues([photoCredit(picture)]));
    const { layers, strokes } = await loadProject(opened.api, opened.file.id);
    await opened.doc.sync(opened.file, layers, strokes);
    await opened.doc.replace(id, pixels, { x: 0, y: 0 });
    await saveImage(opened);
    return `Added the photo as the layer "${name}" on "${opened.file.name}" in #${channel.name}. Look at it with paint_look.`;
  },
}];

const ownSide = (value: unknown) => (Number(value) > 0 ? Math.min(4096, Math.max(64, Math.round(Number(value) / 8) * 8)) : 0);
// The part of a picture given as "x,y,w,h", as a mask, and that part with room around it for the model to see.
function areaMask(value: unknown, w: number, h: number) {
  const text = String(value ?? "").trim();
  if (!text) return null;
  const [x, y, width, height] = (text.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
  const left = Math.max(0, Math.round(x ?? 0));
  const top = Math.max(0, Math.round(y ?? 0));
  const bounds = { x: left, y: top, w: Math.min(w, Math.round((x ?? 0) + (width ?? 0))) - left, h: Math.min(h, Math.round((y ?? 0) + (height ?? 0))) - top };
  if (height === undefined || bounds.w < 1 || bounds.h < 1) throw new Error(`area is "x,y,w,h" inside the picture (${w}x${h}).`);
  const mask = makeCanvas(w, h);
  mask.getContext("2d")!.fillRect(bounds.x, bounds.y, bounds.w, bounds.h);
  return { mask, region: workRegion(bounds, w, h) };
}

export const paintAiSkills: AgentSkill[] = [{
  name: "paint_models",
  description: "Lists the image models offered for paint_generate (with how each wants its prompt written: sentences or booru tags, "
    + "its usual quality words and negative prompt, steps and CFG, and whether it makes transparent pictures itself), the LoRAs (with their base model and trigger words) and upscalers.",
  args: {},
  permissions: ["read:paint"], channelType: "paint", ai: "image", lookup: true,
  async run(context) {
    const models = await context.aiImageModels();
    const of = (kind: string) => models.filter((m) => m.kind === kind);
    const checkpoints = of("checkpoint").map((m) => {
      const style = promptStyleOf(m.family, m.baseModel, m.id);
      return [
        `- ${m.id} (${m.baseModel}, family ${m.family ?? "unknown"}${m.steps ? `, ${m.steps} steps, CFG ${m.cfg}` : ""}). Prompts: ${style.label}. ${style.how}`,
        makesTransparency(m.family) ? "  Makes transparent pictures itself: prefer it with transparent 1." : "",
        m.slowLoras ? "  LoRAs make it much slower." : "",
        style.positive ? `  Usual start: ${style.positive}` : "",
        style.negatives ? (style.negative ? `  Usual negative: ${style.negative}` : "") : "  It ignores the negative prompt.",
      ].filter(Boolean).join("\n");
    });
    const loras = of("lora").map((m) => `- ${m.id} (for ${m.baseModel}, family ${m.family ?? "unknown"}`
      + `${m.steps ? `, ${m.steps} steps, CFG ${m.cfg}` : ""}${m.trainedWords.length ? `; trigger words: ${m.trainedWords.slice(0, 8).join(", ")}` : ""})`);
    const upscalers = of("upscaler").map((m) => `- ${m.id}${m.name ? ` (${m.name})` : ""}`);
    if (!checkpoints.length) return "No image model is offered: one has to be downloaded on an AI Node (Settings > AI).";
    return [`Image models:\n${checkpoints.join("\n")}`, loras.length ? `LoRAs (same family only, weight -2 to 2, default 1):\n${loras.join("\n")}` : "",
      of("layers").length ? `Take a character apart into layers (paint_split_layers): ${of("layers").map((m) => m.name ?? m.id).join(", ")}` : "",
      upscalers.length ? `Upscalers:\n${upscalers.join("\n")}` : ""].filter(Boolean).join("\n\n");
  },
}, {
  name: "paint_generate",
  description: "Makes a picture with an image model (on an AI Node) and puts it on a layer of a paint picture, scaled to the picture: "
    + "a new layer named `layer`, or that layer's pixels replaced when it exists. change 1 starts from the picture as it looks now "
    + "(strength 0 to 1, how much changes; edit models like Qwen Edit follow the prompt as an instruction). transparent 1 gives "
    + "a clear background. Use it for everything that will lie over something else (sprites, characters, icons, items, stickers, logos, "
    + "parts of a rig, separate layers) without being asked, and leave it out for whole scenes, backgrounds and textures. Models that make transparent pictures do it themselves, others are asked for a "
    + "flat backdrop that is then removed. backdrop is that color, like #ff00ff: pick a strong one found nowhere on the subject (not "
    + "green for a frog, not white or black for outlines or eyes), and don't describe a background in the prompt. model is an image model's id (empty: the Images role's). For frames of one "
    + "character, make one, then make the others with change 1 from it, so they stay alike. Write the prompt in the model's style (paint_models). "
    + 'loras is a JSON string like [{"model":"id from paint_models","weight":0.8}] for the same family. Leave steps and cfg at 0 for LoRA or model defaults. '
    + "count makes up to 8 at once, a layer each (name, name 2 ...). area \"x,y,w,h\" in the picture's pixels changes only that part and keeps the rest. "
    + "width and height set the size the model works at (empty: what suits it); sampler and clip_skip are for models that need them. "
    + "If still working, repeat paint_generate with the same Coder and identical arguments until you get the result. This waits for the same job.",
  args: { channel: "string", picture: "string", prompt: "string", negative: "string", layer: "string", change: "number",
    strength: "number", transparent: "number", backdrop: "string", model: "string", seed: "number", steps: "number", cfg: "number", loras: "string",
    count: "number", area: "string", width: "number", height: "number", sampler: "string", clip_skip: "number" },
  permissions: ["read:paint", "write:paint"], channelType: "paint", ai: "image",
  async run(context, args) {
    const channel = await findChannel(context, String(args.channel), "paint");
    const prompt = String(args.prompt ?? "").trim();
    if (!prompt) throw new Error("Say what the picture should show in prompt.");
    const opened = await open(context, channel, args.picture);
    const { w, h } = opened.doc;
    const area = areaMask(args.area, w, h);
    const models = await context.aiImageModels().catch(() => []);
    const wanted = String(args.model ?? "").trim() || await roleModel("image", context.workspaceId);
    const model = models.find((m) => m.kind === "checkpoint" && (!wanted || m.id === wanted));
    if (wanted && !model) throw new Error(`No image model "${wanted}". Offered: ${models.filter((m) => m.kind === "checkpoint").map((m) => m.id).join(", ") || "none"}.`);
    const sampling = sampledWith(args, models, model, "paint_models");
    const family = model?.family ?? null;
    const changing = Number(args.change) === 1 || !!area;
    const region = area?.region ?? { x: 0, y: 0, w, h };
    const own = { width: ownSide(args.width), height: ownSide(args.height) };
    const size = own.width && own.height ? { width: own.width, height: own.height } : generationSize(region.w, region.h, familySide(family));
    const transparent = Number(args.transparent) === 1 && !area;
    const plan = transparent ? transparentPlan(prompt, family, String(args.backdrop ?? "")) : null;
    let image: string | undefined;
    if (changing) {
      const now = makeCanvas(w, h);
      opened.doc.composite(now.getContext("2d")!, null, true);
      image = regionUrl(now, region, size, plan ? plan.color : "#ffffff");
    }
    const urls = await showingProgress(context, channel, opened.file.id, (onProgress) => context.aiImage(String(args.model ?? "").trim() ? { model: model?.id } : {}, {
      prompt: plan?.prompt ?? prompt,
      negativePrompt: String(args.negative ?? "").trim() || undefined,
      width: size.width, height: size.height, count: Math.min(8, Math.max(1, Math.round(Number(args.count) || 1))),
      seed: Number.isFinite(Number(args.seed)) && String(args.seed ?? "") !== "" ? Number(args.seed) : undefined,
      ...sampling,
      sampler: String(args.sampler ?? "").trim() || undefined, clipSkip: Number(args.clip_skip) > 0 ? Math.round(Number(args.clip_skip)) : undefined,
      ...(area ? { mask: maskUrl(area.mask, region, size) } : {}),
      ...(image ? { image, strength: Math.min(1, Math.max(0.05, Number(args.strength) || 0.6)) } : {}),
    }, undefined, onProgress));
    if (!urls.length) throw new Error("The image model gave no picture.");
    const name = String(args.layer ?? "").trim() || `Generated: ${prompt.slice(0, 40)}`;
    const credits = mergeCredits([{ made: `Made with ${model?.id ?? "an image model"}` }], image ? creditsOf(opened.layers) : []);
    const names: string[] = [];
    // The first ends up on top, as the one shown first.
    for (const [i, url] of [...urls.entries()].reverse()) {
      let result = await canvasOf(url);
      if (plan) result = await clearBackdrop(result, opened.file.pixelArt);
      const layer = await layerFor(opened, i ? `${name} ${i + 1}` : name);
      await opened.doc.replace(layer.id, placedResult(result, region, { w, h }, area?.mask ?? null), { x: 0, y: 0 });
      // Refused by workspaces with an older plugin, which the picture doesn't depend on.
      await setLayer(opened.api, layer.id, creditValues(credits)).catch((e) => console.warn("The picture's credits weren't kept:", e));
      names.unshift(layer.name);
    }
    await saveImage(opened);
    return `Made ${names.map((n) => `"${n}"`).join(", ")} on "${opened.file.name}" in #${channel.name} (${size.width}x${size.height} from the model, scaled to ${region.w}x${region.h})`
      + `${plan ? `, with a clear background (${plan.native ? "made transparent by the model" : `a ${plan.color} backdrop removed`})` : ""}. Look at it with paint_look before going on.`;
  },
}, {
  name: "paint_remove_background",
  description: "Removes the background of a picture's layer. It works best when the picture was made for it: generate with "
    + "paint_generate transparent 1 and a backdrop color that differs from everything on the subject. method shape (default, no AI) "
    + "finds the backdrop from the edges, even a soft gradient, and cuts along a smoothed outline: smooth is pixels (default 2, more "
    + "loses thin parts), holes 1 also clears backdrop showing through the subject (between an arm and the body). color takes out one "
    + "color by how close pixels are to it (color like #00ff00, empty: the color along the edges). auto uses the cut-out model, when "
    + "downloaded in Settings > AI. tolerance 0 to 100, about 12 by default: lower it if parts of the subject go. edge grows or shrinks "
    + "the outline by pixels (-1 or -2 cuts off a leftover rim of backdrop; positive takes back too much taken); feather fades it over "
    + "pixels. keep_colors 1 (with color) only fades pixels and leaves their colors alone, for a high tolerance that tints the subject. "
    + "paint_undo takes it back.",
  args: { channel: "string", picture: "string", layer: "string", method: "string", color: "string", tolerance: "number", edge: "number", feather: "number", smooth: "number", holes: "number", keep_colors: "number" },
  permissions: ["read:paint", "write:paint"], channelType: "paint",
  async run(context, args) {
    const channel = await findChannel(context, String(args.channel), "paint");
    const opened = await open(context, channel, args.picture);
    const layer = await layerFor(opened, args.layer);
    const wanted = String(args.method ?? "").trim().toLowerCase();
    const method = wanted === "auto" || wanted === "color" ? wanted : "shape";
    if (method === "auto" && !localCutout()) throw new Error("The cut-out model isn't downloaded on this device (Settings > AI). Use method shape.");
    const number = (value: unknown, usual: number) => (String(value ?? "") !== "" && Number.isFinite(Number(value)) ? Number(value) : usual);
    const tolerance = number(args.tolerance, 12);
    const edge = { grow: Math.round(Number(args.edge) || 0), feather: Math.max(0, Math.round(Number(args.feather) || 0)) };
    const pixelArt = opened.file.pixelArt;
    await cutOut(opened, layer, method === "auto" ? { method, edge } : method === "shape" ? {
      method, tolerance, smooth: pixelArt ? 0 : Math.max(0, number(args.smooth, 2)), holes: Number(args.holes) === 1, hard: pixelArt, ...edge,
    } : {
      method, color: hexColor.test(String(args.color ?? "").trim()) ? String(args.color).trim() : undefined,
      tolerance, softness: 10, fromEdges: true,
      keepColors: Number(args.keep_colors) === 1, edge,
    });
    // A background color under the layers would still show, so it goes too.
    const hadBackground = !!opened.file.background;
    if (hadBackground) {
      await setFile(opened.api, opened.file.id, { background: "" });
      opened.doc.file = { ...opened.doc.file, background: "" };
    }
    await saveImage(opened);
    return `Removed the background of "${layer.name}"${hadBackground ? " and the picture's background color" : ""} on "${opened.file.name}" in #${channel.name} ${method === "auto" ? "with the cut-out model" : method === "color" ? "by its color" : "by its shape"}. Check it with paint_look.`;
  },
}];

export const paintIndex: AgentIndexer = {
  permissions: ["read:paint"], noun: "pictures",
  async items(context, channels) {
    return (await rowsOfChannels(context, "paint", tables.files, channels)).filter((r) => r.deleted !== true && r.kind !== "folder")
      .map((r) => ({ channelId: Number(r.channel_id), id: Number(r.id), label: String(r.name ?? "") }));
  },
};
