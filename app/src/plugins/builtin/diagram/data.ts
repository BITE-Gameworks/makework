// What members do in a diagram channel, as plain table reads and writes (decision 0058): the checks here run on the
// device making the change.
import { ShownError, type PluginClient } from "../../../api/client";
import type { ApiValue } from "../../../api/types";
import type { Accessor } from "solid-js";
import { Changes } from "../../batch";
import { createLive } from "../../live";
import type { ExportSetting } from "../canvas/export";
import { encodeText, shapeStyleText, structuredKinds, toEdge, toPage, toRow, toShape, type DiagramEdge, type DiagramRow, type DiagramPage, type DiagramShape, type EdgeKind, type PageChange, type Port, type ShapeChange, type ShapeKind, type DiagramStyle } from "./model";

type Row = Record<string, ApiValue>;

export const tables = { pages: "diagram_pages", shapes: "diagram_shapes", edges: "diagram_edges", rows: "diagram_rows" } as const;

const shapeKindSet = new Set<string>(["rect", "rounded", "ellipse", "diamond", "parallelogram", "cylinder", "document", "actor", "cloud", "note",
  "text", "image", "icon", "container", "swimlane", "group", ...structuredKinds]);
const edgeKinds = new Set(["straight", "orthogonal", "curved"]);
const ports = new Set(["n", "e", "s", "w", "c"]);
const rowSections = new Set(["attributes", "operations", "literals", "columns"]);
const visibilities = new Set(["", "+", "-", "#", "~"]);
const batchSize = 500;
const isContainer = (kind: unknown) => kind === "container" || kind === "swimlane" || kind === "group";
const living = (rows: Row[]) => rows.filter((row) => row.deleted !== true);

function batches<T>(items: T[]): T[][] {
  const out: T[][] = [];
  for (let at = 0; at < items.length; at += batchSize) out.push(items.slice(at, at + batchSize));
  return out;
}

async function one(api: PluginClient, table: string, id: number, what: string): Promise<Row> {
  const [row] = await api.read(table, { id });
  if (!row) throw new ShownError(`That ${what} no longer exists.`);
  return row;
}

function finite(value: unknown, field: string): number {
  const number = Number(value);
  if (value === null || value === undefined || !Number.isFinite(number)) throw new ShownError(`'${field}' must be a finite number.`);
  return number;
}

function objectText(value: string, what: string): string {
  try {
    const parsed: unknown = JSON.parse(value);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return value;
  } catch {
    // Reported below.
  }
  throw new ShownError(`'${what}' must be a JSON object.`);
}

function exportsText(items: ExportSetting[]): string {
  if (items.some((item) => !item || !Number.isFinite(Number(item.scale)) || Number(item.scale) <= 0 || Number(item.scale) > 8
    || !["png", "jpg", "webp", "svg", "pdf"].includes(String(item.format)) || typeof item.suffix !== "string"))
    throw new ShownError("Export settings need a scale up to 8, a format (png, jpg, webp, svg or pdf) and a suffix.");
  return JSON.stringify(items.map((item) => ({ scale: Number(item.scale), format: item.format, suffix: String(item.suffix).slice(0, 100) })));
}

function pointsText(points: { x: number; y: number }[]): string {
  if (points.some((point) => !point || typeof point !== "object" || !Number.isFinite(Number(point.x)) || !Number.isFinite(Number(point.y))))
    throw new ShownError("Connector waypoints must have finite x and y coordinates.");
  return JSON.stringify(points);
}

async function sendInBatches<T>(api: PluginClient, items: T[], add: (changes: Changes, item: T) => void): Promise<number[]> {
  const ids: number[] = [];
  for (const batch of batches(items)) {
    const changes = new Changes();
    for (const item of batch) add(changes, item);
    ids.push(...((await changes.send(api)) as number[]));
  }
  return ids;
}

const setDeleted = (table: string) => async (api: PluginClient, ids: number[], deleted: boolean) => {
  await sendInBatches(api, ids, (changes, id) => changes.update(table, { deleted }, { id }));
};

const nextZ = (rows: Row[]) => Math.max(0, ...rows.map((row) => Number(row.z) || 0)) + 1;

export const listPages = async (api: PluginClient, channelId: number): Promise<DiagramPage[]> =>
  living(await api.read(tables.pages, { channel_id: channelId })).map(toPage);

export const createPages = (api: PluginClient, channelId: number) =>
  createLive<DiagramPage[]>(api, [], () => channelId, () => listPages(api, channelId));

export async function addPage(api: PluginClient, channelId: number, name: string): Promise<{ id: number }> {
  const trimmed = name.trim();
  if (!trimmed) throw new ShownError("A page needs a name.");
  const z = nextZ(await api.read(tables.pages, { channel_id: channelId }));
  return { id: await api.insert(tables.pages, { channel_id: channelId, name: encodeText(trimmed), z, background: "", grid: true, exports: "[]" }) };
}

export async function updatePage(api: PluginClient, id: number, changes: PageChange): Promise<void> {
  const values: Row = {};
  if (changes.name !== undefined) {
    if (!changes.name.trim()) throw new ShownError("A page needs a name.");
    values.name = encodeText(changes.name);
  }
  if (changes.background !== undefined) {
    if (changes.background !== "" && !/^#[0-9a-f]{6}$/i.test(changes.background)) throw new ShownError("The background must be empty or #rrggbb.");
    values.background = changes.background;
  }
  if (changes.grid !== undefined) values.grid = !!changes.grid;
  if (changes.exports !== undefined) values.exports = exportsText(changes.exports);
  if (Object.keys(values).length) await api.update(tables.pages, values, { id: Number((await one(api, tables.pages, id, "page")).id) });
}

export const listShapes = async (api: PluginClient, pageId: number): Promise<DiagramShape[]> =>
  living(await api.read(tables.shapes, { page_id: pageId })).map(toShape);
export const createShapes = (api: PluginClient, pageId: number | Accessor<number>) => {
  const id = typeof pageId === "function" ? pageId : () => pageId;
  return createLive<DiagramShape[]>(api, [], id, () => listShapes(api, id()));
};

export interface NewShape {
  ref?: string;
  parent_id?: number | null;
  parent_ref?: string;
  kind: ShapeKind;
  x: number;
  y: number;
  w: number;
  h: number;
  rotation?: number;
  z?: number;
  text?: string;
  style?: DiagramStyle;
  exports?: ExportSetting[];
}

const newShapeStyle: DiagramStyle = { fill: "var(--mw-light)", stroke: "var(--mw-text)", strokeWidth: 1.5, textColor: "var(--mw-text)", fontSize: 14, align: "center", dash: false };

function checkSize(w: number, h: number) {
  if (w <= 0 || h <= 0) throw new ShownError("Shape width and height must be positive.");
}

// Parents come before children; parent_ref names an earlier shape of the list. Without a z, a shape goes on top.
export async function addShapes(api: PluginClient, pageId: number, shapes: NewShape[]): Promise<number[]> {
  await one(api, tables.pages, pageId, "page");
  const existing = new Map((await api.read(tables.shapes, { page_id: pageId })).map((row) => [Number(row.id), row]));
  let z = nextZ([...existing.values()]);
  const kinds = new Map<string, string>();
  const byRef = new Map<string, number>();
  const ids: number[] = [];
  for (const batch of batches(shapes)) {
    const changes = new Changes();
    const local = new Map<string, { $id: number }>();
    for (const item of batch) {
      if (!shapeKindSet.has(item.kind)) throw new ShownError(`Unknown shape kind '${item.kind}'.`);
      let parent: number | { $id: number } | null = item.parent_id ?? null;
      if (item.parent_ref !== undefined) {
        parent = local.get(item.parent_ref) ?? byRef.get(item.parent_ref) ?? null;
        if (parent === null) throw new ShownError(`Unknown parent_ref '${item.parent_ref}'.`);
        if (!isContainer(kinds.get(item.parent_ref))) throw new ShownError("Only a container, swimlane or group on this page can hold shapes.");
      } else if (parent !== null) {
        const row = existing.get(parent);
        if (!row || !isContainer(row.kind)) throw new ShownError("Only a container, swimlane or group on this page can hold shapes.");
      }
      const w = finite(item.w, "w");
      const h = finite(item.h, "h");
      checkSize(w, h);
      const at = item.z ?? z++;
      const insert = changes.insert(tables.shapes, {
        page_id: pageId, parent_id: parent, kind: item.kind, x: finite(item.x, "x"), y: finite(item.y, "y"), w, h,
        rotation: finite(item.rotation ?? 0, "rotation"), z: finite(at, "z"), text: item.text !== undefined ? encodeText(item.text) : "",
        style: shapeStyleText(item.style ?? newShapeStyle), exports: exportsText(item.exports ?? []), deleted: false,
      });
      if (item.ref !== undefined) {
        local.set(item.ref, insert);
        kinds.set(item.ref, item.kind);
      }
    }
    const result = (await changes.send(api)) as number[];
    batch.forEach((item, i) => item.ref !== undefined && byRef.set(item.ref, result[i]));
    ids.push(...result);
  }
  return ids;
}

export async function updateShapes(api: PluginClient, changes: Map<number, ShapeChange>): Promise<void> {
  const list = [...changes];
  if (!list.length) return;
  const first = await one(api, tables.shapes, list[0][0], "shape");
  const rows = new Map((await api.read(tables.shapes, { page_id: Number(first.page_id) })).map((row) => [Number(row.id), row]));
  const shape = (id: number) => {
    const row = rows.get(id);
    if (!row) throw new ShownError("That shape no longer exists.");
    return row;
  };
  await sendInBatches(api, list, (commit, [id, change]) => {
    const current = shape(id);
    const values: Row = {};
    if (change.parentId !== undefined) {
      const parentId = change.parentId;
      if (parentId !== null) {
        const parent = rows.get(parentId);
        if (!parent || Number(parent.page_id) !== Number(current.page_id) || !isContainer(parent.kind))
          throw new ShownError("Only a container, swimlane or group on this page can hold shapes.");
      }
      for (let p = parentId; p !== null;) {
        if (p === id) throw new ShownError("A shape can't go inside itself.");
        const row = shape(p);
        p = row.parent_id == null ? null : Number(row.parent_id);
      }
      values.parent_id = parentId;
    }
    for (const field of ["x", "y", "w", "h", "rotation", "z"] as const)
      if (change[field] !== undefined) values[field] = finite(change[field], field);
    if (values.w !== undefined || values.h !== undefined) checkSize(Number(values.w ?? 1), Number(values.h ?? 1));
    if (change.kind !== undefined) {
      if (!shapeKindSet.has(change.kind)) throw new ShownError(`Unknown shape kind '${change.kind}'.`);
      values.kind = change.kind;
    }
    if (change.text !== undefined) values.text = encodeText(change.text ?? "");
    if (change.style) values.style = objectText(shapeStyleText(change.style), "style");
    if (change.exports) values.exports = exportsText(change.exports);
    if (Object.keys(values).length) commit.update(tables.shapes, values, { id });
  });
}

const shapesDeleted = setDeleted(tables.shapes);
export const removeShapes = (api: PluginClient, ids: number[]) => shapesDeleted(api, ids, true);
export const restoreShapes = (api: PluginClient, ids: number[]) => shapesDeleted(api, ids, false);

export const listEdges = async (api: PluginClient, pageId: number): Promise<DiagramEdge[]> =>
  living(await api.read(tables.edges, { page_id: pageId })).map(toEdge);

export const createEdges = (api: PluginClient, pageId: number | Accessor<number>) => {
  const id = typeof pageId === "function" ? pageId : () => pageId;
  return createLive<DiagramEdge[]>(api, [], id, () => listEdges(api, id()));
};

export interface NewEdge {
  parent_id?: number | null;
  from_id: number | null;
  from_port: Port;
  from_x?: number;
  from_y?: number;
  to_id: number | null;
  to_port: Port;
  to_x?: number;
  to_y?: number;
  points?: { x: number; y: number }[];
  kind?: EdgeKind;
  start_arrow?: string;
  end_arrow?: string;
  label?: string;
  start_label?: string;
  end_label?: string;
  from_row?: number | null;
  to_row?: number | null;
  style?: DiagramEdge["style"];
}

// How a new connector looks unless it says otherwise.
export const defaultEdgeStyle = (): DiagramEdge["style"] => ({ stroke: "var(--mw-text-muted)", strokeWidth: 1.5, dash: false });

// What a page's connectors may end on: its visible shapes and their rows.
async function endTargets(api: PluginClient, pageId: number) {
  const shapes = new Map(living(await api.read(tables.shapes, { page_id: pageId })).map((row) => [Number(row.id), row]));
  const rows = new Map((await Promise.all([...shapes.keys()].map((id) => api.read(tables.rows, { shape_id: id })))).flat()
    .map((row) => [Number(row.id), row]));
  return { shapes, rows };
}

type Targets = Awaited<ReturnType<typeof endTargets>>;

// One end of a connector as columns: on a visible shape of the page (or one of its rows), or free at a point.
function endColumns(targets: Targets, side: "from" | "to", id: number | null, port: string, x: unknown, y: unknown, rowId: number | null | undefined): Row {
  if (!ports.has(port)) throw new ShownError("Unknown connector port.");
  if (rowId != null) {
    const row = targets.rows.get(rowId);
    if (!row || id == null || Number(row.shape_id) !== id) throw new ShownError("A connector can only end on a row of the shape it ends on.");
  }
  if (id == null) {
    if (x == null || y == null || !Number.isFinite(Number(x)) || !Number.isFinite(Number(y)))
      throw new ShownError("A connector end without a shape needs finite x and y coordinates.");
    return { [`${side}_id`]: null, [`${side}_port`]: port, [`${side}_x`]: Number(x), [`${side}_y`]: Number(y), [`${side}_row`]: null };
  }
  if (!targets.shapes.has(id)) throw new ShownError("Connector endpoints must be visible shapes on this page.");
  return { [`${side}_id`]: id, [`${side}_port`]: port, [`${side}_x`]: null, [`${side}_y`]: null, [`${side}_row`]: rowId ?? null };
}

// Connectors belong to a group on their page, or to none.
function edgeParent(targets: Targets, parentId: number | null | undefined): number | null {
  if (parentId == null) return null;
  if (targets.shapes.get(parentId)?.kind !== "group") throw new ShownError("Connectors can only go in a group on their page.");
  return parentId;
}

export async function addEdges(api: PluginClient, pageId: number, edges: NewEdge[]): Promise<number[]> {
  await one(api, tables.pages, pageId, "page");
  const targets = await endTargets(api, pageId);
  return sendInBatches(api, edges, (changes, edge) => {
    const from = endColumns(targets, "from", edge.from_id, edge.from_port, edge.from_x, edge.from_y, edge.from_row);
    const to = endColumns(targets, "to", edge.to_id, edge.to_port, edge.to_x, edge.to_y, edge.to_row);
    if (from.from_id !== null && from.from_id === to.to_id) throw new ShownError("A connector can't start and end on the same shape.");
    if (!edgeKinds.has(edge.kind ?? "orthogonal")) throw new ShownError(`Unknown connector kind '${edge.kind}'.`);
    changes.insert(tables.edges, {
      page_id: pageId, parent_id: edgeParent(targets, edge.parent_id), ...from, ...to, points: pointsText(edge.points ?? []),
      kind: edge.kind ?? "orthogonal", start_arrow: edge.start_arrow ?? "", end_arrow: edge.end_arrow ?? "arrow", label: encodeText(edge.label ?? ""),
      start_label: encodeText(edge.start_label ?? ""), end_label: encodeText(edge.end_label ?? ""),
      style: JSON.stringify(edge.style ?? defaultEdgeStyle()), deleted: false,
    });
  });
}

export async function updateEdges(api: PluginClient, changes: Map<number, Partial<DiagramEdge>>): Promise<void> {
  const list = [...changes];
  if (!list.length) return;
  const first = await one(api, tables.edges, list[0][0], "connector");
  const pageId = Number(first.page_id);
  const edges = new Map((await api.read(tables.edges, { page_id: pageId })).map((row) => [Number(row.id), row]));
  const targets = await endTargets(api, pageId);
  await sendInBatches(api, list, (commit, [id, change]) => {
    const current = edges.get(id);
    if (!current) throw new ShownError("That connector no longer exists.");
    const values: Row = {};
    if (change.parentId !== undefined) values.parent_id = edgeParent(targets, change.parentId);
    const num = (value: ApiValue) => (value == null ? null : Number(value));
    if ([change.fromId, change.fromPort, change.fromPoint, change.fromRow].some((v) => v !== undefined))
      Object.assign(values, endColumns(targets, "from", change.fromId !== undefined ? change.fromId : num(current.from_id),
        change.fromPort ?? String(current.from_port ?? "c"), change.fromPoint?.x ?? current.from_x, change.fromPoint?.y ?? current.from_y,
        change.fromRow !== undefined ? change.fromRow : num(current.from_row)));
    if ([change.toId, change.toPort, change.toPoint, change.toRow].some((v) => v !== undefined))
      Object.assign(values, endColumns(targets, "to", change.toId !== undefined ? change.toId : num(current.to_id),
        change.toPort ?? String(current.to_port ?? "c"), change.toPoint?.x ?? current.to_x, change.toPoint?.y ?? current.to_y,
        change.toRow !== undefined ? change.toRow : num(current.to_row)));
    if (change.points !== undefined) values.points = pointsText(change.points);
    if (change.kind !== undefined) {
      if (!edgeKinds.has(change.kind)) throw new ShownError(`Unknown connector kind '${change.kind}'.`);
      values.kind = change.kind;
    }
    if (change.startArrow !== undefined) values.start_arrow = change.startArrow;
    if (change.endArrow !== undefined) values.end_arrow = change.endArrow;
    if (change.label !== undefined) values.label = encodeText(change.label);
    if (change.startLabel !== undefined) values.start_label = encodeText(change.startLabel);
    if (change.endLabel !== undefined) values.end_label = encodeText(change.endLabel);
    if (change.style !== undefined) values.style = JSON.stringify(change.style);
    if (Object.keys(values).length) commit.update(tables.edges, values, { id });
  });
}

const edgesDeleted = setDeleted(tables.edges);
export const removeEdges = (api: PluginClient, ids: number[]) => edgesDeleted(api, ids, true);
export const restoreEdges = (api: PluginClient, ids: number[]) => edgesDeleted(api, ids, false);

// The rows of a page's classes and tables (rows.ts).
export async function listRows(api: PluginClient, pageId: number): Promise<DiagramRow[]> {
  const shapes = living(await api.read(tables.shapes, { page_id: pageId })).map((row) => Number(row.id));
  return living((await Promise.all(shapes.map((id) => api.read(tables.rows, { shape_id: id })))).flat()).map(toRow);
}

export const createRows = (api: PluginClient, pageId: Accessor<number>) =>
  createLive<DiagramRow[]>(api, [], pageId, () => listRows(api, pageId()));

export type RowChange = Partial<Omit<DiagramRow, "id" | "shapeId">>;

function rowColumns(row: RowChange): Row {
  const out: Row = {
    ...(row.section !== undefined ? { section: row.section } : {}),
    ...(row.z !== undefined ? { z: finite(row.z, "z") } : {}),
    ...(row.name !== undefined ? { name: encodeText(row.name) } : {}),
    ...(row.type !== undefined ? { type: encodeText(row.type) } : {}),
    ...(row.params !== undefined ? { params: encodeText(row.params) } : {}),
    ...(row.value !== undefined ? { value: encodeText(row.value) } : {}),
    ...(row.visibility !== undefined ? { visibility: row.visibility } : {}),
    ...(row.marks !== undefined ? { marks: row.marks.join(",") } : {}),
  };
  for (const [field, value] of Object.entries(out))
    if (typeof value === "string" && value.length > 2000) throw new ShownError(`A row's ${field} is too long.`);
  if (out.section !== undefined && !rowSections.has(String(out.section))) throw new ShownError(`Unknown row section '${out.section}'.`);
  if (out.visibility !== undefined && !visibilities.has(String(out.visibility))) throw new ShownError("Unknown visibility.");
  return out;
}

export async function addRows(api: PluginClient, rows: (RowChange & { shapeId: number })[]): Promise<number[]> {
  const shapes = new Map<number, Row>();
  const tops = new Map<number, number>();
  for (const shapeId of new Set(rows.map((row) => row.shapeId))) {
    const shape = await one(api, tables.shapes, shapeId, "shape");
    if (shape.deleted === true || !(structuredKinds as readonly string[]).includes(String(shape.kind))) throw new ShownError("Only a class or a table has rows.");
    shapes.set(shapeId, shape);
    tops.set(shapeId, nextZ(await api.read(tables.rows, { shape_id: shapeId })));
  }
  return sendInBatches(api, rows, (changes, row) => {
    const z = row.z ?? tops.get(row.shapeId)!;
    tops.set(row.shapeId, Math.max(tops.get(row.shapeId)!, z + 1));
    changes.insert(tables.rows, {
      shape_id: row.shapeId, section: "attributes", name: "", type: "", params: "", value: "", visibility: "", marks: "",
      ...rowColumns({ ...row, z }), deleted: false,
    });
  });
}

export async function updateRows(api: PluginClient, changes: Map<number, RowChange>): Promise<void> {
  await sendInBatches(api, [...changes], (commit, [id, change]) => {
    const values = rowColumns(change);
    if (Object.keys(values).length) commit.update(tables.rows, values, { id });
  });
}

const rowsDeleted = setDeleted(tables.rows);
export const removeRows = (api: PluginClient, ids: number[]) => rowsDeleted(api, ids, true);
export const restoreRows = (api: PluginClient, ids: number[]) => rowsDeleted(api, ids, false);
