// What members do in a paint channel, as plain table reads and writes. The tables are a declared plugin's
// (manifest.json), which every member replays without running this code, so older apps keep them by installing the
// plugin's package from the workspace; the checks here run on the device making the change.
import { paintBlends } from "../canvas/blends";
import { ShownError, type PluginClient } from "../../../api/client";
import type { ApiValue } from "../../../api/types";
import { Changes } from "../../batch";

type Row = Record<string, ApiValue>;

export const tables = {
  files: "makework_paint_files",
  layers: "makework_paint_layers",
  strokes: "makework_paint_strokes",
  brushes: "makework_paint_brushes",
  palettes: "makework_paint_palettes",
  sources: "makework_paint_sources",
} as const;

export { paintBlends };
export const strokeModes = ["over", "erase", "copy"] as const;
export type StrokeMode = (typeof strokeModes)[number];

const maxSide = 8192;
const maxPixels = 8192 * 8192;
const maxName = 255;
const maxLabel = 120;
const hexColor = /^#[0-9a-f]{6}$/i;
// Strokes a resize drops, per commit (a declared plugin's batch takes at most 1000 changes).
const dropBatch = 900;

const now = () => new Date().toISOString();
const alive = (rows: Row[]) => rows.filter((r) => r.deleted !== true);

async function rowOf(api: PluginClient, table: string, id: number, what: string): Promise<Row> {
  const [found] = await api.read(table, { id });
  if (!found || found.deleted === true) throw new ShownError(`That ${what} is no longer there.`);
  return found;
}

function cleanName(value: string): string {
  const result = value.trim();
  if (!result || result.length > maxName || /[\\/\0]/.test(result)) throw new ShownError("Names are 1 to 255 characters and can't contain / or \\.");
  return result;
}

async function checkUnique(api: PluginClient, channelId: number, parentId: number | null, name: string, except?: number) {
  const siblings = alive(await api.read(tables.files, { channel_id: channelId })).filter((r) => (r.parent_id ?? null) === parentId);
  if (siblings.some((r) => r.id !== except && String(r.name).toLowerCase() === name.toLowerCase()))
    throw new ShownError(`There is already a "${name}" there.`);
}

// The folder a project or folder goes in: one of the same channel, and never itself or inside itself.
async function checkParent(api: PluginClient, channelId: number, parentId: number | null, moving?: number) {
  if (parentId === null) return;
  const all = new Map(alive(await api.read(tables.files, { channel_id: channelId })).map((r) => [Number(r.id), r]));
  const folder = all.get(parentId);
  if (!folder || folder.kind !== "folder") throw new ShownError("A picture goes in a folder of the same channel.");
  for (let at: Row | undefined = folder; at; at = at.parent_id == null ? undefined : all.get(Number(at.parent_id)))
    if (Number(at.id) === moving) throw new ShownError("A folder can't go inside itself.");
}

function checkSize(width: number, height: number, scale: number) {
  const w = Math.round(width * scale);
  const h = Math.round(height * scale);
  if (!(width > 0 && height > 0 && scale > 0) || w > maxSide || h > maxSide || w * h > maxPixels)
    throw new ShownError(`A picture is at most ${maxSide} pixels on a side.`);
  return { width, height, scale };
}

function cleanBackground(value: string) {
  if (value && !hexColor.test(value)) throw new ShownError("A background is #rrggbb, or empty for transparent.");
  return value.toLowerCase();
}

const cleanColors = (colors: string[]) => JSON.stringify(colors.map(String).filter((c) => hexColor.test(c)).map((c) => c.toLowerCase()));

export const listFiles = async (api: PluginClient, channelId: number) => alive(await api.read(tables.files, { channel_id: channelId }));

export interface NewProject {
  parentId: number | null;
  name: string;
  width: number;
  height: number;
  scale: number;
  background: string;
  pixelArt: boolean;
  // An image for the first layer (an imported picture), as a content ref.
  hash?: string;
  // What that image is made with (Layer.credits), as JSON.
  credits?: string;
}

const layerValues = (channelId: ApiValue, fileId: ApiValue | { $id: number }, name: string, z: number, hash: string) => ({
  channel_id: channelId, file_id: fileId, name: name.slice(0, maxName) || "Layer", z, visible: true, opacity: 1, blend: "normal",
  locked: false, alpha_lock: false, hash, created_at: now(), updated_at: now(), deleted: false,
}) as Record<string, ApiValue | { $id: number }>;

export async function addProject(api: PluginClient, channelId: number, p: NewProject): Promise<{ id: number; layer_id: number }> {
  const name = cleanName(p.name);
  await checkParent(api, channelId, p.parentId);
  await checkUnique(api, channelId, p.parentId, name);
  const hash = p.hash?.startsWith("mwc:") ? p.hash : "";
  const [id, layerId] = await newerColumns<LayerValues, (number | null)[]>(p.credits ? { credits: p.credits } : {}, (values) => {
    const changes = new Changes();
    const file = changes.insert(tables.files, {
      channel_id: channelId, parent_id: p.parentId, kind: "file", name, ...checkSize(p.width, p.height, p.scale),
      background: cleanBackground(p.background), pixel_art: p.pixelArt, grid: p.pixelArt, palette_id: null, image: hash,
      created_at: now(), updated_at: now(), deleted: false,
    });
    changes.insert(tables.layers, { ...layerValues(channelId, file, "Layer 1", 1, hash), ...(values as Row) });
    return changes.send(api);
  });
  return { id: id!, layer_id: layerId! };
}

export async function addFolder(api: PluginClient, channelId: number, parentId: number | null, folderName: string): Promise<{ id: number }> {
  const name = cleanName(folderName);
  await checkParent(api, channelId, parentId);
  await checkUnique(api, channelId, parentId, name);
  return {
    id: await api.insert(tables.files, {
      channel_id: channelId, parent_id: parentId, kind: "folder", name, width: 0, height: 0, scale: 1, background: "", pixel_art: false,
      grid: false, palette_id: null, image: "", created_at: now(), updated_at: now(), deleted: false,
    }),
  };
}

export async function renameFile(api: PluginClient, fileId: number, newName: string) {
  const file = await rowOf(api, tables.files, fileId, "picture");
  const name = cleanName(newName);
  await checkUnique(api, Number(file.channel_id), (file.parent_id ?? null) as number | null, name, fileId);
  await api.update(tables.files, { name, updated_at: now() }, { id: fileId });
}

export async function moveFile(api: PluginClient, fileId: number, parentId: number | null) {
  const file = await rowOf(api, tables.files, fileId, "picture");
  await checkParent(api, Number(file.channel_id), parentId, fileId);
  await checkUnique(api, Number(file.channel_id), parentId, String(file.name), fileId);
  await api.update(tables.files, { parent_id: parentId, updated_at: now() }, { id: fileId });
}

// Deletes or brings back a picture or a folder with everything in it; returns their ids.
async function setDeleted(api: PluginClient, fileId: number, deleted: boolean): Promise<{ ids: number[] }> {
  const [root] = await api.read(tables.files, { id: fileId });
  if (!root) throw new ShownError("That picture is no longer there.");
  const all = await api.read(tables.files, { channel_id: Number(root.channel_id) });
  const ids = [fileId];
  for (let i = 0; i < ids.length; i++) for (const child of all) if (Number(child.parent_id) === ids[i] && child.id !== ids[i]) ids.push(Number(child.id));
  const changes = new Changes();
  for (const id of ids) changes.update(tables.files, { deleted, updated_at: now() }, { id });
  await changes.send(api);
  return { ids };
}
export const removeFile = (api: PluginClient, fileId: number) => setDeleted(api, fileId, true);
export const restoreFile = (api: PluginClient, fileId: number) => setDeleted(api, fileId, false);

export async function setFile(api: PluginClient, fileId: number, values: { background?: string; pixel_art?: boolean; grid?: boolean; palette_id?: number | null }) {
  const clean: Row = { ...values };
  if (values.background !== undefined) clean.background = cleanBackground(values.background);
  await api.update(tables.files, { ...clean, updated_at: now() }, { id: fileId });
}

// Saves the picture flattened (a content ref of its PNG).
export async function setImage(api: PluginClient, fileId: number, image: string) {
  if (!image.startsWith("mwc:")) throw new ShownError("The picture must be saved as content.");
  await api.update(tables.files, { image }, { id: fileId });
}

// Saves the mask for image generation (a content ref of its PNG, or "" for none).
export async function setMask(api: PluginClient, fileId: number, mask: string) {
  if (mask && !mask.startsWith("mwc:")) throw new ShownError("The mask must be saved as content.");
  try {
    await api.update(tables.files, { mask }, { id: fileId });
  } catch (e) {
    if (/column/i.test((e as Error).message))
      throw new ShownError("The mask stays on this device: sharing it needs a newer Image plugin in this workspace. Update it from the bar above the picture.");
    throw e;
  }
}

// Sets a picture's size and resolution with its layers' new pixels (the caller resamples or crops them), dropping
// the strokes painted since their old base images.
export async function resizeFile(api: PluginClient, fileId: number, size: { width: number; height: number; scale: number }, layers: { id: number; hash: string; object?: string }[]) {
  const checked = checkSize(size.width, size.height, size.scale);
  const strokes = await api.read(tables.strokes, { file_id: fileId });
  for (let i = 0; i < strokes.length; i += dropBatch) {
    const changes = new Changes();
    for (const s of strokes.slice(i, i + dropBatch)) changes.delete(tables.strokes, { id: s.id });
    await changes.send(api);
  }
  const changes = new Changes();
  for (const { id, hash, object } of layers) changes.update(tables.layers, { hash, ...(object ? { object } : {}), updated_at: now() }, { id });
  changes.update(tables.files, { ...checked, updated_at: now() }, { id: fileId });
  await changes.send(api);
}

export type LayerValues = Partial<{
  name: string; z: number; visible: boolean; opacity: number; blend: string; locked: boolean; alpha_lock: boolean; parent_id: number | null; clip: boolean;
  object: string; raster: boolean; credits: string;
}>;

// Groups, masks, clipping, editable text and shapes, and rasterizing need columns that workspaces with an older Paint don't have.
// Credits do too, but work isn't refused over them: only a change of the credits alone is.
const newerColumns = async <V extends object, T>(values: V, write: (values: V) => Promise<T>): Promise<T> => {
  try {
    return await write(values);
  } catch (e) {
    if ("credits" in values && /column/i.test((e as Error).message)) {
      const { credits: _, ...rest } = values;
      return newerColumns(rest as V, write);
    }
    if (["kind", "parent_id", "clip", "object", "raster"].some((c) => c in values) && /column/i.test((e as Error).message))
      throw new ShownError("Layer groups, masks, clipping and editable text need a newer Image plugin in this workspace: update it from the bar above the picture.");
    throw e;
  }
};

export async function addLayer(api: PluginClient, fileId: number, name: string, z: number, hash?: string,
  values: LayerValues & { kind?: "group" | "mask" } = {}): Promise<{ id: number }> {
  const file = await rowOf(api, tables.files, fileId, "picture");
  const row = layerValues(file.channel_id, fileId, name, z, hash?.startsWith("mwc:") ? hash : "") as Row;
  return { id: await newerColumns(values, (kept) => api.insert(tables.layers, { ...row, ...kept })) };
}

export async function setLayer(api: PluginClient, layerId: number, values: LayerValues) {
  const clean: Row = { ...values };
  if (values.blend !== undefined && !paintBlends.includes(values.blend)) throw new ShownError(`Blends: ${paintBlends.join(", ")}.`);
  if (values.opacity !== undefined) clean.opacity = Math.min(1, Math.max(0, values.opacity));
  if (values.name !== undefined) clean.name = values.name.slice(0, maxName) || "Layer";
  await newerColumns(clean, (kept) => {
    if (!Object.keys(kept).length) throw new ShownError("Credits need a newer Image plugin in this workspace: update it from the bar above the picture.");
    return api.update(tables.layers, { ...kept, updated_at: now() }, { id: layerId });
  });
}

// Deletes or brings back layers as one change (a group with everything in it).
export async function removeLayers(api: PluginClient, layerIds: number[], deleted = true) {
  const changes = new Changes();
  for (const id of layerIds) changes.update(tables.layers, { deleted, updated_at: now() }, { id });
  await changes.send(api);
}

// Paints a patch on a layer: its PNG (base64, or a content ref when big) over a rectangle, in a mode.
export async function addStroke(api: PluginClient, at: { channelId: number; fileId: number; layerId: number }, r: { x: number; y: number; w: number; h: number }, mode: StrokeMode, data: string) {
  return api.insert(tables.strokes, {
    channel_id: at.channelId, file_id: at.fileId, layer_id: at.layerId,
    x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.w), h: Math.round(r.h), mode, data, created_at: now(),
  });
}

// Sets a layer's base image to its pixels with these strokes painted in, and drops the strokes, as one change (with
// what else changes about the layer).
export async function bakeLayer(api: PluginClient, layerId: number, hash: string, strokeIds: number[], values: LayerValues = {}) {
  await newerColumns(values, (kept) => {
    const changes = new Changes();
    for (const id of strokeIds.slice(0, dropBatch)) changes.delete(tables.strokes, { id, layer_id: layerId });
    changes.update(tables.layers, { hash, ...kept, updated_at: now() }, { id: layerId });
    return changes.send(api);
  });
}

export const addBrush = async (api: PluginClient, channelId: number, b: { name: string; tip: string; settings: string; source: string }) => ({
  id: await api.insert(tables.brushes, {
    channel_id: channelId, name: b.name.slice(0, maxLabel) || "Brush", tip: b.tip, settings: b.settings, source: b.source, created_at: now(), deleted: false,
  }),
});
export const setBrush = (api: PluginClient, id: number, values: { name?: string; settings?: string }) =>
  api.update(tables.brushes, { ...values, ...(values.name !== undefined ? { name: values.name.slice(0, maxLabel) || "Brush" } : {}) }, { id });
export const removeBrush = (api: PluginClient, id: number) => api.update(tables.brushes, { deleted: true }, { id });

export const addPalette = async (api: PluginClient, channelId: number, name: string, colors: string[]) => ({
  id: await api.insert(tables.palettes, { channel_id: channelId, name: name.slice(0, maxLabel) || "Palette", colors: cleanColors(colors), created_at: now(), deleted: false }),
});
export const setPalette = (api: PluginClient, id: number, values: { name?: string; colors?: string[] }) =>
  api.update(tables.palettes, {
    ...(values.name !== undefined ? { name: values.name.slice(0, maxLabel) || "Palette" } : {}),
    ...(values.colors !== undefined ? { colors: cleanColors(values.colors) } : {}),
  }, { id });
export const removePalette = (api: PluginClient, id: number) => api.update(tables.palettes, { deleted: true }, { id });
