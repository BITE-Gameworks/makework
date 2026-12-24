// What members do in a design channel, as plain table reads and writes (decision 0058): the checks here run on the
// device making the change.
import { ShownError, type PluginClient } from "../../../api/client";
import type { ApiValue } from "../../../api/types";
import { decodeEmoji, encodeEmoji } from "../../../markdown/emoji";
import { Changes } from "../../batch";
import { createLive } from "../../live";
import { kinds, propsText, toNode, toRow, type Change, type DesignNode, type NodeKind, type Props } from "./model";

type Row = Record<string, ApiValue>;

export const tables = {
  nodes: "design_nodes", pages: "design_pages", colors: "design_colors", palettes: "design_palettes", values: "design_color_values",
  renders: "design_renders",
} as const;

export interface NewNode {
  ref?: string;
  parent_id?: number | null;
  parent_ref?: string;
  kind: NodeKind;
  name: string;
  z?: number;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation?: number;
  props: Props;
  url?: string | null;
  thumb?: string | null;
}

export async function listNodes(api: PluginClient, channelId: number): Promise<DesignNode[]> {
  return (await api.read(tables.nodes, { channel_id: channelId })).filter((row) => row.deleted !== true).map(toNode);
}

export const createNodes = (api: PluginClient, channelId: number) =>
  createLive<DesignNode[]>(api, [], () => channelId, () => listNodes(api, channelId));

// Changes sent as one commit; a declared plugin's batch takes up to 1000.
const batchSize = 500;
const containers = new Set(["frame", "group"]);

function batches<T>(items: T[]): T[][] {
  const out: T[][] = [];
  for (let at = 0; at < items.length; at += batchSize) out.push(items.slice(at, at + batchSize));
  return out;
}

const byId = (rows: Row[]) => new Map(rows.map((row) => [Number(row.id), row]));

// A layer's parent is a frame or group of the same document.
function checkParent(rows: Map<number, Row>, channelId: number, parentId: number | null) {
  if (parentId === null) return;
  const parent = rows.get(parentId);
  if (!parent || Number(parent.channel_id) !== channelId) throw new ShownError("A layer's parent must be in the same document.");
  if (!containers.has(String(parent.kind))) throw new ShownError("Only frames and groups can hold other layers.");
}

// In batches of one commit each; parents come before children, and parent_ref names an earlier layer of the list.
// Without a z, a layer goes on top of its parent's layers.
export async function addNodes(api: PluginClient, channelId: number, nodes: NewNode[]): Promise<number[]> {
  const rows = byId(await api.read(tables.nodes, { channel_id: channelId }));
  const tops = new Map<number | null, number>();
  for (const row of rows.values()) {
    const parent = row.parent_id == null ? null : Number(row.parent_id);
    tops.set(parent, Math.max(tops.get(parent) ?? 0, Number(row.z) || 0));
  }
  const byRef = new Map<string, number>();
  const ids: number[] = [];
  const createdAt = new Date().toISOString();
  for (const batch of batches(nodes)) {
    const changes = new Changes();
    // Layers of this batch: their insert, and their kind for the layers inside them.
    const local = new Map<string, { insert: { $id: number }; kind: NodeKind }>();
    const localTops = new Map<string, number>();
    for (const n of batch) {
      if (!kinds.includes(n.kind)) throw new ShownError(`Unknown layer kind '${n.kind}'.`);
      const ref = n.parent_ref;
      const inBatch = ref !== undefined ? local.get(ref) : undefined;
      let parent: number | { $id: number } | null;
      let z: number;
      if (inBatch) {
        if (!containers.has(inBatch.kind)) throw new ShownError("Only frames and groups can hold other layers.");
        parent = inBatch.insert;
        z = n.z ?? (localTops.get(ref!) ?? 0) + 1;
        localTops.set(ref!, Math.max(localTops.get(ref!) ?? 0, z));
      } else {
        if (ref !== undefined && !byRef.has(ref)) throw new ShownError(`Unknown parent_ref '${ref}'.`);
        const parentId = ref !== undefined ? byRef.get(ref)! : n.parent_id ?? null;
        checkParent(rows, channelId, parentId);
        parent = parentId;
        z = n.z ?? (tops.get(parentId) ?? 0) + 1;
        tops.set(parentId, Math.max(tops.get(parentId) ?? 0, z));
      }
      const insert = changes.insert(tables.nodes, {
        channel_id: channelId, parent_id: parent, kind: n.kind, name: encodeEmoji(n.name),
        z, x: n.x, y: n.y, width: n.width, height: n.height, rotation: n.rotation ?? 0, props: propsText(n.props),
        url: n.url ?? null, thumb: n.thumb ?? null, created_at: createdAt, deleted: false,
      });
      if (n.ref !== undefined) local.set(n.ref, { insert, kind: n.kind });
    }
    const result = (await changes.send(api)) as number[];
    batch.forEach((n, i) => {
      rows.set(result[i], { id: result[i], channel_id: channelId, kind: n.kind });
      if (n.ref !== undefined) byRef.set(n.ref, result[i]);
      if (n.ref !== undefined && localTops.has(n.ref)) tops.set(result[i], localTops.get(n.ref)!);
    });
    ids.push(...result);
  }
  return ids;
}

export async function updateNodes(api: PluginClient, changes: Map<number, Change>): Promise<void> {
  const moving = [...changes].filter(([, change]) => change.parentId !== undefined);
  if (moving.length) {
    const [first] = await api.read(tables.nodes, { id: moving[0][0] });
    const rows = byId(await api.read(tables.nodes, { channel_id: Number(first?.channel_id) }));
    for (const [id, change] of moving) {
      const row = rows.get(id);
      if (!row) throw new ShownError("That layer no longer exists.");
      checkParent(rows, Number(row.channel_id), change.parentId!);
      for (let p = change.parentId ?? null; p !== null; p = rows.get(p)?.parent_id == null ? null : Number(rows.get(p)!.parent_id))
        if (p === id) throw new ShownError("A layer can't go inside itself.");
    }
  }
  for (const batch of batches([...changes])) {
    const commit = new Changes();
    for (const [id, change] of batch) commit.update(tables.nodes, toRow(change), { id });
    await commit.send(api);
  }
}

// Deleting only hides layers, so undo brings them back with the same ids.
async function setDeleted(api: PluginClient, ids: number[], deleted: boolean): Promise<void> {
  for (const batch of batches(ids)) {
    const changes = new Changes();
    for (const id of batch) changes.update(tables.nodes, { deleted }, { id });
    await changes.send(api);
  }
}
export const removeNodes = (api: PluginClient, ids: number[]) => setDeleted(api, ids, true);
export const restoreNodes = (api: PluginClient, ids: number[]) => setDeleted(api, ids, false);

export interface ColorVar {
  id: number;
  name: string;
  z: number;
}

export interface Palettes {
  id: number;      // always 0, for createLive
  colors: ColorVar[];
  palettes: ColorVar[];
  // palette id -> color id -> #rrggbb
  values: Record<number, Record<number, string>>;
}

const byZ = (rows: Record<string, ApiValue>[]) => rows.slice().sort((a, b) => Number(a.z) - Number(b.z))
  .map((r) => ({ id: Number(r.id), name: decodeEmoji(String(r.name ?? "")), z: Number(r.z) }));

const living = async (api: PluginClient, table: string, channelId: number) =>
  (await api.read(table, { channel_id: channelId })).filter((row) => row.deleted !== true);

export async function readPalettes(api: PluginClient, channelId: number): Promise<{ colors: Row[]; palettes: Row[]; values: Row[] }> {
  const [colors, palettes, values] = await Promise.all([
    living(api, tables.colors, channelId), living(api, tables.palettes, channelId), api.read(tables.values, { channel_id: channelId }),
  ]);
  return { colors, palettes, values };
}

export const createPalettes = (api: PluginClient, channelId: number) =>
  createLive<Palettes>(api, { id: 0, colors: [], palettes: [], values: {} }, () => channelId, async () => {
    const r = await readPalettes(api, channelId);
    const values: Palettes["values"] = {};
    for (const v of r.values) (values[Number(v.palette_id)] ??= {})[Number(v.color_id)] = String(v.value);
    return { id: 0, colors: byZ(r.colors), palettes: byZ(r.palettes), values };
  });

// The document's page settings, null until something was set.
export async function readPage(api: PluginClient, channelId: number): Promise<Row | null> {
  return (await api.read(tables.pages, { channel_id: channelId }))[0] ?? null;
}

// The page background as stored, and the palette everyone sees (null: the first).
export const createPage = (api: PluginClient, channelId: number) =>
  createLive<{ id: number; background: string; palette: number | null }>(api, { id: 0, background: "", palette: null }, () => channelId, async () => {
    const page = await readPage(api, channelId);
    return { id: 0, background: String(page?.background ?? ""), palette: page?.palette_id ? Number(page.palette_id) : null };
  });

async function setPageValues(api: PluginClient, channelId: number, values: Row) {
  const page = await readPage(api, channelId);
  if (page) await api.update(tables.pages, values, { id: Number(page.id) });
  else await api.insert(tables.pages, { channel_id: channelId, name: "Page 1", background: "", z: 1, palette_id: null, ...values });
}

export async function setPalette(api: PluginClient, channelId: number, paletteId: number) {
  await one(api, tables.palettes, paletteId, "palette");
  await setPageValues(api, channelId, { palette_id: paletteId });
}

// The background: "" for the theme's, #rrggbb or ref:<color id>.
export async function setPage(api: PluginClient, channelId: number, background: string) {
  if (background && !/^#[0-9a-f]{6}$/i.test(background) && !/^ref:\d+$/.test(background))
    throw new ShownError("The background must be '', #rrggbb or ref:<color id>.");
  await setPageValues(api, channelId, { background });
}

async function one(api: PluginClient, table: string, id: number, what: string): Promise<Row> {
  const [row] = await api.read(table, { id });
  if (!row) throw new ShownError(`That ${what} no longer exists.`);
  return row;
}

function hex(value: unknown): string {
  if (!/^#[0-9a-f]{6}$/i.test(String(value))) throw new ShownError("A color must look like #1e1e1e.");
  return String(value).toLowerCase();
}

const nextZ = (rows: Row[]) => Math.max(0, ...rows.map((row) => Number(row.z) || 0)) + 1;

// A color's value in one palette, in `changes`.
async function valueChange(api: PluginClient, changes: Changes, channelId: number, paletteId: number | { $id: number }, colorId: number | { $id: number }, value: string) {
  const [row] = typeof paletteId === "number" && typeof colorId === "number" ? await api.read(tables.values, { palette_id: paletteId, color_id: colorId }) : [];
  if (row) changes.update(tables.values, { value }, { id: Number(row.id) });
  else changes.insert(tables.values, { channel_id: channelId, palette_id: paletteId, color_id: colorId, value });
}

// Palette and color changes by name (`add-color`, `rename-palette`, ...), each one commit. Returns the new row's id
// for additions.
export async function paletteAction(api: PluginClient, action: string, args: Row): Promise<{ id?: number }> {
  const changes = new Changes();
  const what = action.slice(action.indexOf("-") + 1);
  const table = what === "color" ? tables.colors : tables.palettes;
  switch (action) {
    case "add-color": {
      const channelId = Number(args.channel_id);
      const value = hex(args.value);
      let palettes = (await living(api, tables.palettes, channelId)).map((p) => Number(p.id) as number | { $id: number });
      if (palettes.length === 0) palettes = [changes.insert(tables.palettes, { channel_id: channelId, name: "Palette 1", z: 1, deleted: false })];
      const color = changes.insert(tables.colors, {
        channel_id: channelId, name: String(args.name), z: nextZ(await api.read(tables.colors, { channel_id: channelId })), deleted: false,
      });
      for (const palette of palettes) await valueChange(api, changes, channelId, palette, color, value);
      const ids = await changes.send(api);
      return { id: ids[color.$id]! };
    }
    case "add-palette": {
      const channelId = Number(args.channel_id);
      const source = args.copy_from ?? (await living(api, tables.palettes, channelId))[0]?.id ?? null;
      const palette = changes.insert(tables.palettes, {
        channel_id: channelId, name: String(args.name), z: nextZ(await api.read(tables.palettes, { channel_id: channelId })), deleted: false,
      });
      if (source !== null)
        for (const v of await api.read(tables.values, { palette_id: Number(source) }))
          changes.insert(tables.values, { channel_id: channelId, palette_id: palette, color_id: Number(v.color_id), value: String(v.value) });
      const ids = await changes.send(api);
      return { id: ids[palette.$id]! };
    }
    case "set-color": {
      const palette = await one(api, tables.palettes, Number(args.palette_id), "palette");
      await one(api, tables.colors, Number(args.color_id), "color");
      await valueChange(api, changes, Number(palette.channel_id), Number(palette.id), Number(args.color_id), hex(args.value));
      break;
    }
    case "rename-color": case "rename-palette":
      changes.update(table, { name: String(args.name) }, { id: Number((await one(api, table, Number(args.id), what)).id) });
      break;
    case "move-color": case "move-palette":
      changes.update(table, { z: Number(args.z) }, { id: Number((await one(api, table, Number(args.id), what)).id) });
      break;
    case "remove-color": case "remove-palette": case "restore-color": case "restore-palette":
      changes.update(table, { deleted: action.startsWith("remove") }, { id: Number((await one(api, table, Number(args.id), what)).id) });
      break;
    default:
      throw new ShownError(`Unknown palette change '${action}'.`);
  }
  await changes.send(api);
  return {};
}
