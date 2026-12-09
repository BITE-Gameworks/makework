// Agent skills of paint channels. Positions and sizes are pixels of the picture, from its top left corner.
import { findChannel, rowsOfChannels } from "../../../agents/skillKit";
import { imageForModel } from "../../../agents/images";
import { contentBlob, ensureContent, refHash } from "../../../core/content";
import { prepareUpload } from "../../../core/files";
import { linkUrl } from "../../../core/links";
import type { AgentIndexer, AgentSkill, BotContext } from "../../types";
import { addLayer, addProject, setImage, tables } from "./data";
import { importedSize, loadProject, pixelSize, toFile, type Layer, type PaintFile } from "./model";
import type { PaintContent } from "./content";
import { PaintDoc, drawShape, floodMask, makeCanvas, type Region } from "./raster";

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
  const api = context.write("paint");
  const doc = new PaintDoc(api, workspaceContent(context.workspaceId), file, () => {});
  const { layers, strokes } = await loadProject(api, file.id);
  await doc.sync(file, layers, strokes);
  return { file, doc, layers, api };
}

async function layerFor(opened: Awaited<ReturnType<typeof open>>, name: unknown): Promise<Layer> {
  const wanted = String(name ?? "").trim().toLowerCase();
  const found = wanted ? opened.layers.find((l) => l.name.toLowerCase() === wanted) : [...opened.layers].reverse().find((l) => l.visible && !l.locked);
  if (found) {
    if (found.locked) throw new Error(`The layer "${found.name}" is locked.`);
    return found;
  }
  const z = (opened.layers[opened.layers.length - 1]?.z ?? 0) + 1;
  const { id } = await addLayer(opened.api, opened.file.id, String(name ?? "").trim() || "Layer 1", z);
  const { layers, strokes } = await loadProject(opened.api, opened.file.id);
  await opened.doc.sync(opened.file, layers, strokes);
  opened.layers = layers;
  return layers.find((l) => l.id === id)!;
}

// Saves the picture flattened, for the readable folder and embeds.
async function saveImage(opened: Awaited<ReturnType<typeof open>>) {
  await setImage(opened.api, opened.file.id, await opened.doc.content.store(await opened.doc.png(true), `${opened.file.name}.png`));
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

type Shape = { kind?: string; x?: number; y?: number; w?: number; h?: number; x2?: number; y2?: number; points?: string; color?: string; width?: number; filled?: boolean; tolerance?: number };

// Draws the shapes on two buffers, one to paint and one to erase with, and returns their bounds.
function drawShapes(doc: PaintDoc, layer: Layer, shapes: Shape[], pixel: boolean) {
  const paint = makeCanvas(doc.w, doc.h);
  const erase = makeCanvas(doc.w, doc.h);
  let painted: Region | null = null;
  let erased: Region | null = null;
  for (const s of shapes) {
    const clearing = erases(s.color);
    const target = (clearing ? erase : paint).getContext("2d")!;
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
    if (clearing) erased = union(erased, r);
    else painted = union(painted, r);
  }
  return { paint, erase, painted, erased };
}

export const paintSkills: AgentSkill[] = [{
  name: "paint_list",
  description: "Lists the pictures of a paint channel with their folders, pixel sizes and layers.",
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
      const names = layers.filter((l) => Number(l.file_id) === f.id && l.deleted !== true).sort((a, b) => Number(a.z) - Number(b.z)).map((l) => String(l.name));
      return `"${path(f)}" ${w}x${h} pixels${f.pixelArt ? ", pixel art" : ""}${f.background ? `, background ${f.background}` : ", transparent"}; layers bottom to top: ${names.join(", ")}`;
    }).join("\n");
  },
}, {
  name: "paint_new",
  description: "Adds a picture to a paint channel. width and height are pixels; pixel_art 1 for hard pixels (sprites, icons: keep them small, like 16 to 64); background is like #ffffff, or empty for transparent.",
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
  description: "Paints shapes on a picture's layer (layer empty: the top layer; a new name adds that layer). shapes is a JSON list, each one of: {\"kind\":\"rect\"|\"ellipse\",\"x\",\"y\",\"w\",\"h\"}, {\"kind\":\"line\",\"x\",\"y\",\"x2\",\"y2\"}, {\"kind\":\"path\"|\"polygon\",\"points\":\"10,10 90,10 50,80\"}, {\"kind\":\"fill\",\"x\",\"y\",\"tolerance\"} (flood fill), with \"color\" (#rrggbb, or \"erase\" to clear), \"width\" (line width) and \"filled\" (false for outlines). Later shapes go on top.",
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
  name: "paint_look",
  description: "Shows you a picture of a paint channel as it looks now, to check what was painted.",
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

export const paintIndex: AgentIndexer = {
  permissions: ["read:paint"], noun: "pictures",
  async items(context, channels) {
    return (await rowsOfChannels(context, "paint", tables.files, channels)).filter((r) => r.deleted !== true && r.kind !== "folder")
      .map((r) => ({ channelId: Number(r.channel_id), id: Number(r.id), label: String(r.name ?? "") }));
  },
};
