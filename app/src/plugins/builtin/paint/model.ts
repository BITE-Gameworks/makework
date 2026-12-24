// A paint channel's projects, layers, strokes, brushes and palettes as the view uses them (the tables: data.ts).
import { parseCredits, type Credit } from "../../../core/credits";
import type { PluginClient } from "../../../api/client";
import type { ApiValue } from "../../../api/types";
import { createLive } from "../../live";
import { listFiles, tables } from "./data";
import { apart, inOrder } from "./layerTree";

type Row = Record<string, ApiValue>;

export interface PaintFile {
  id: number;
  channelId: number;
  parentId: number | null;
  kind: "file" | "folder";
  name: string;
  width: number;
  height: number;
  scale: number;          // pixels per unit of size
  background: string;     // #rrggbb, or "" for transparent
  pixelArt: boolean;
  grid: boolean;
  paletteId: number | null;
  image: string;          // the picture flattened, a content ref ("" until saved)
  mask: string;           // where image generation may change it, a content ref ("": no mask)
}

export interface Layer {
  id: number;
  fileId: number;
  // A group holds the layers whose parentId it is; a mask shows the layer or group that is its parent where it is painted.
  kind: "layer" | "group" | "mask";
  parentId: number | null;
  // Shows only where the layer below it (the first one not clipped itself) has paint.
  clip: boolean;
  name: string;
  z: number;
  visible: boolean;
  opacity: number;
  blend: string;
  locked: boolean;
  alphaLock: boolean;
  hash: string;
  // The text or shape it was made from (objects.ts) as JSON, or "". Its pixels are a picture of that, until it is
  // rasterized: then they can be painted on, and the object is kept to go back to.
  object: string;
  raster: boolean;
  // A rasterized group: a layer with its own pixels, what was in it kept out of sight to go back to.
  wasGroup: boolean;
  // Whose pictures, or which model's, its pixels are made of.
  credits: Credit[];
}

export type StrokeMode = "over" | "erase" | "copy";

export interface Stroke {
  id: number;
  layerId: number;
  x: number;
  y: number;
  w: number;
  h: number;
  mode: StrokeMode;
  data: string;
  authorId: number;
  createdAt: string;
}

export interface InstalledBrush {
  id: number;
  name: string;
  tip: string;
  settings: string;
  source: string;
}

export interface Palette {
  id: number;
  name: string;
  colors: string[];
}

const num = (v: ApiValue, fallback = 0) => (v === null || v === undefined || Number.isNaN(Number(v)) ? fallback : Number(v));
const id = (v: ApiValue) => (v === null || v === undefined ? null : Number(v));

export const toFile = (r: Row): PaintFile => ({
  id: Number(r.id), channelId: Number(r.channel_id), parentId: id(r.parent_id), kind: r.kind === "folder" ? "folder" : "file", name: String(r.name ?? "Untitled"),
  width: num(r.width, 1), height: num(r.height, 1), scale: num(r.scale, 1), background: String(r.background ?? ""),
  pixelArt: r.pixel_art === true, grid: r.grid === true, paletteId: id(r.palette_id),
  image: String(r.image ?? ""), mask: String(r.mask ?? ""),
});

export const toLayer = (r: Row): Layer => ({
  id: Number(r.id), fileId: Number(r.file_id), kind: r.kind === "mask" || (r.kind === "group" && r.raster !== true) ? r.kind : "layer", parentId: id(r.parent_id), clip: r.clip === true,
  name: String(r.name ?? "Layer"), z: num(r.z), visible: r.visible !== false,
  opacity: num(r.opacity, 1), blend: String(r.blend || "normal"), locked: r.locked === true, alphaLock: r.alpha_lock === true, hash: String(r.hash ?? ""),
  object: String(r.object ?? ""), raster: r.raster === true, wasGroup: r.kind === "group" && r.raster === true, credits: parseCredits(r.credits),
});

export const toStroke = (r: Row): Stroke => ({
  id: Number(r.id), layerId: Number(r.layer_id), x: num(r.x), y: num(r.y), w: num(r.w), h: num(r.h),
  mode: r.mode === "erase" || r.mode === "copy" ? r.mode : "over", data: String(r.data ?? ""), authorId: num(r.author_id), createdAt: String(r.created_at ?? ""),
});

const parseColors = (text: ApiValue) => {
  try {
    const colors = JSON.parse(String(text ?? "[]")) as unknown;
    return Array.isArray(colors) ? colors.map(String).filter((c) => /^#[0-9a-f]{6}$/i.test(c)) : [];
  } catch {
    return [];
  }
};

// Strokes in the order they are painted: by when they were made, ties by id.
export const strokeOrder = (a: Stroke, b: Stroke) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id - b.id);

// A project's raster size in pixels.
export const pixelSize = (f: { width: number; height: number; scale: number }) => ({
  w: Math.max(1, Math.round(f.width * f.scale)),
  h: Math.max(1, Math.round(f.height * f.scale)),
});

export const createFiles = (api: PluginClient, channelId: number) =>
  createLive<PaintFile[]>(api, [], () => channelId, async () =>
    (await listFiles(api, channelId)).map(toFile));

export const createBrushes = (api: PluginClient, channelId: number) =>
  createLive<InstalledBrush[]>(api, [], () => channelId, async () =>
    (await api.read(tables.brushes, { channel_id: channelId })).filter((r) => r.deleted !== true)
      .map((r) => ({ id: Number(r.id), name: String(r.name ?? "Brush"), tip: String(r.tip ?? ""), settings: String(r.settings ?? "{}"), source: String(r.source ?? "") })));

export const createPalettes = (api: PluginClient, channelId: number) =>
  createLive<Palette[]>(api, [], () => channelId, async () =>
    (await api.read(tables.palettes, { channel_id: channelId })).filter((r) => r.deleted !== true)
      .map((r) => ({ id: Number(r.id), name: String(r.name ?? "Palette"), colors: parseColors(r.colors) })));

// Whether a layer is a text or shape that can still be edited, so nothing can be painted on it.
export const isObject = (l: Pick<Layer, "object" | "raster">) => l.object !== "" && !l.raster;

// A project's layers (as inOrder gives them, bottom first), those kept in rasterized groups, and its strokes (in
// painting order).
export async function loadProject(api: PluginClient, fileId: number): Promise<{ layers: Layer[]; stored: Layer[]; strokes: Stroke[] }> {
  const [layers, strokes] = await Promise.all([api.read(tables.layers, { file_id: fileId }), api.read(tables.strokes, { file_id: fileId })]);
  const { shown, stored } = apart(layers.filter((r) => r.deleted !== true).map((r) => toLayer(r as Row)));
  return {
    layers: inOrder(shown), stored,
    strokes: strokes.map((r) => toStroke(r as Row)).sort(strokeOrder),
  };
}

// The size an imported image gets: small images become pixel art, shown 8 times as large.
export function importedSize(width: number, height: number) {
  const pixelArt = width <= 256 && height <= 256;
  const scale = pixelArt ? 1 / 8 : 1;
  return { width: width / scale, height: height / scale, scale, pixelArt };
}
