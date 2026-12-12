// A diagram channel on disk: in .diagram/ each page as JSON and a picture of it (SVG). What changes in the JSON
// changes on the page: shapes, connectors and rows by their id, new ones with an id nothing else has (or none), and
// ones taken out are deleted once someone says so.
import type { ApiValue } from "../../../api/types";
import { changedInBoth, changedOnlyOnDisk, stableJson } from "../../diskKit";
import type { PluginClient } from "../../../api/client";
import type { DiskContext, DiskEntry, DiskLayout } from "../../types";
import {
  addEdges, addRows, addShapes, defaultEdgeStyle, removeEdges, removeRows, removeShapes, updateEdges, updatePage, updateRows, updateShapes, type NewShape,
} from "./data";
import {
  defaultStyle, toEdge, toPage, toRow, toShape,
  type DiagramEdge, type DiagramPage, type DiagramRow, type DiagramShape, type PageChange, type ShapeChange,
} from "./model";
import { renderDiagramSvg } from "./render";

const folder = ".diagram";
const jsonName = (id: number) => `page-${id}.json`;
const svgName = (id: number) => `page-${id}.svg`;

interface PageData {
  page: DiagramPage;
  shapes: DiagramShape[];
  edges: DiagramEdge[];
  rows: DiagramRow[];
}

// A page's parts by id, as read from disk: any of them may miss fields, be new or be gone.
type Read<T> = (Partial<T> & { id?: unknown })[];

const documentOf = (data: PageData) => `${JSON.stringify(data, null, 2)}\n`;

function pagesOf(context: DiskContext): PageData[] {
  const living = (table: string, by?: { column: string; ids: Iterable<number> }) =>
    context.rows("diagram", table, by).filter((row) => row.deleted !== true) as Record<string, ApiValue>[];
  return living("diagram_pages").map((row) => {
    const page = toPage(row);
    const shapes = living("diagram_shapes", { column: "page_id", ids: [page.id] }).map(toShape);
    return {
      page, shapes,
      edges: living("diagram_edges", { column: "page_id", ids: [page.id] }).map(toEdge),
      rows: living("diagram_rows", { column: "shape_id", ids: shapes.map((s) => s.id) }).map(toRow),
    };
  });
}

// The fields of `keys` that `next` has and that differ from `old`.
function differing<T extends object, K extends keyof T>(old: T, next: Partial<T>, keys: readonly K[]): Partial<Pick<T, K>> {
  const out: Partial<Pick<T, K>> = {};
  for (const key of keys) if (next[key] !== undefined && stableJson(next[key]) !== stableJson(old[key])) out[key] = next[key];
  return out;
}

const shapeKeys = ["parentId", "kind", "x", "y", "w", "h", "rotation", "z", "text", "style", "exports"] as const;
const edgeKeys = ["parentId", "fromId", "fromPort", "fromPoint", "fromRow", "toId", "toPort", "toPoint", "toRow", "points", "kind",
  "startArrow", "endArrow", "label", "startLabel", "endLabel", "style"] as const;
const rowKeys = ["section", "z", "name", "type", "params", "value", "visibility", "marks"] as const;

// Shapes in containers after the containers they are in.
function parentsFirst(shapes: Read<DiagramShape>): Read<DiagramShape> {
  const byId = new Map(shapes.map((s) => [s.id, s]));
  const out = new Set<Read<DiagramShape>[number]>();
  const add = (shape: Read<DiagramShape>[number], seen: Set<unknown>) => {
    if (out.has(shape)) return;
    const parent = shape.parentId == null ? undefined : byId.get(shape.parentId);
    if (parent && !seen.has(parent)) add(parent, seen.add(shape));
    out.add(shape);
  };
  for (const shape of shapes) add(shape, new Set());
  return [...out];
}

async function applyPage(api: PluginClient, old: PageData, text: string): Promise<{ what: string; remove(): Promise<void> } | null> {
  const next = JSON.parse(text) as { page?: PageChange; shapes?: Read<DiagramShape>; edges?: Read<DiagramEdge>; rows?: Read<DiagramRow> };
  for (const key of ["shapes", "edges", "rows"] as const)
    if (next[key] !== undefined && !Array.isArray(next[key])) throw new Error(`"${key}" must be a list.`);
  const pageId = old.page.id;

  if (next.page) {
    const page = differing(old.page, next.page, ["name", "background", "grid", "exports"]);
    if (Object.keys(page).length) await updatePage(api, pageId, page);
  }

  // Ids as written on disk to the ids their rows got.
  const shapeIds = new Map<unknown, number>(old.shapes.map((s) => [s.id, s.id]));
  const rowIds = new Map<unknown, number>(old.rows.map((r) => [r.id, r.id]));
  const idIn = (ids: Map<unknown, number>, id: unknown, what: string): number | null => {
    if (id === null || id === undefined) return null;
    const found = ids.get(id);
    if (found === undefined) throw new Error(`There is no ${what} ${String(id)} on the page.`);
    return found;
  };

  const shapes = next.shapes ?? old.shapes;
  const newShapes = parentsFirst(shapes.filter((s) => !shapeIds.has(s.id)));
  const refs = new Map(newShapes.map((s, i) => [s.id, `new-${i}`]));
  const made = await addShapes(api, pageId, newShapes.map((s, i): NewShape => ({
    ref: `new-${i}`, kind: s.kind ?? "rect", x: s.x ?? 0, y: s.y ?? 0, w: s.w ?? 120, h: s.h ?? 64, rotation: s.rotation, z: s.z,
    ...(s.parentId != null && refs.has(s.parentId) ? { parent_ref: refs.get(s.parentId) } : { parent_id: idIn(shapeIds, s.parentId, "shape") }),
    text: s.text, style: { ...defaultStyle(s.kind ?? "rect"), ...s.style }, exports: s.exports,
  })));
  newShapes.forEach((s, i) => s.id !== undefined && shapeIds.set(s.id, made[i]));

  const shapeById = new Map(old.shapes.map((s) => [s.id, s]));
  const shapeChanges = new Map<number, ShapeChange>();
  for (const shape of shapes) {
    const before = shapeById.get(shape.id as number);
    if (!before) continue;
    const change = differing(before, shape, shapeKeys);
    if (change.parentId !== undefined) change.parentId = idIn(shapeIds, change.parentId, "shape");
    if (Object.keys(change).length) shapeChanges.set(before.id, change);
  }
  await updateShapes(api, shapeChanges);

  const rows = next.rows ?? old.rows;
  const newRows = rows.filter((r) => !rowIds.has(r.id));
  const madeRows = await addRows(api, newRows.map(({ id: _id, ...row }) => ({ ...row, shapeId: idIn(shapeIds, row.shapeId, "shape")! })));
  newRows.forEach((r, i) => r.id !== undefined && rowIds.set(r.id, madeRows[i]));
  const rowById = new Map(old.rows.map((r) => [r.id, r]));
  const rowChanges = new Map(rows.flatMap((row) => {
    const before = rowById.get(row.id as number);
    const change = before && differing(before, row, rowKeys);
    return change && Object.keys(change).length ? [[before.id, change] as const] : [];
  }));
  if (rowChanges.size) await updateRows(api, rowChanges);

  const edges = next.edges ?? old.edges;
  const edgeById = new Map(old.edges.map((e) => [e.id, e]));
  const ends = <T extends Partial<DiagramEdge>>(edge: T): T => ({
    ...edge,
    ...(edge.parentId !== undefined ? { parentId: idIn(shapeIds, edge.parentId, "shape") } : {}),
    ...(edge.fromId !== undefined ? { fromId: idIn(shapeIds, edge.fromId, "shape") } : {}),
    ...(edge.toId !== undefined ? { toId: idIn(shapeIds, edge.toId, "shape") } : {}),
    ...(edge.fromRow !== undefined ? { fromRow: idIn(rowIds, edge.fromRow, "row") } : {}),
    ...(edge.toRow !== undefined ? { toRow: idIn(rowIds, edge.toRow, "row") } : {}),
  });
  await addEdges(api, pageId, edges.filter((e) => !edgeById.has(e.id as number)).map(ends).map((e) => ({
    parent_id: e.parentId, from_id: e.fromId ?? null, from_port: e.fromPort ?? "e", from_x: e.fromPoint?.x, from_y: e.fromPoint?.y, from_row: e.fromRow,
    to_id: e.toId ?? null, to_port: e.toPort ?? "w", to_x: e.toPoint?.x, to_y: e.toPoint?.y, to_row: e.toRow, points: e.points, kind: e.kind,
    start_arrow: e.startArrow, end_arrow: e.endArrow, label: e.label, start_label: e.startLabel, end_label: e.endLabel,
    style: { ...defaultEdgeStyle(), ...e.style },
  })));
  const edgeChanges = new Map(edges.flatMap((edge) => {
    const before = edgeById.get(edge.id as number);
    const change = before && differing(before, edge, edgeKeys);
    return change && Object.keys(change).length ? [[before.id, ends(change)] as const] : [];
  }));
  if (edgeChanges.size) await updateEdges(api, edgeChanges);

  const gone = <T extends { id: number }>(before: T[], now: { id?: unknown }[]) => {
    const kept = new Set(now.map((item) => item.id));
    return before.filter((item) => !kept.has(item.id)).map((item) => item.id);
  };
  const goneShapes = gone(old.shapes, shapes);
  const goneEdges = gone(old.edges, edges);
  const goneRows = gone(old.rows, rows).filter((id) => !goneShapes.includes(rowById.get(id)!.shapeId));
  const counts = ([[goneShapes.length, "shape"], [goneEdges.length, "connector"], [goneRows.length, "row"]] as const).filter(([n]) => n > 0);
  if (!counts.length) return null;
  return {
    what: `${counts.map(([n, what]) => `${n} ${what}${n === 1 ? "" : "s"}`).join(", ")} of the page "${old.page.name}" ${counts.length === 1 && counts[0][0] === 1 ? "was" : "were"}`,
    remove: async () => {
      if (goneEdges.length) await removeEdges(api, goneEdges);
      if (goneRows.length) await removeRows(api, goneRows);
      if (goneShapes.length) await removeShapes(api, goneShapes);
    },
  };
}

export const diagramDisk: DiskLayout = {
  about: "In `.diagram/`, each page as `page-<id>.json` (its shapes, connectors and the rows of classes and tables) and a picture of it, `page-<id>.svg`. "
    + "Edits of the JSON are taken back: change fields, or add shapes, connectors and rows with an id of your own that the others can refer to "
    + "(they get a real one). What you take out is deleted after someone confirms it in the app. The `.svg` is only written.",
  entries(context): DiskEntry[] {
    return pagesOf(context).flatMap((data) => [
      { path: [folder, jsonName(data.page.id)], text: documentOf(data) },
      { path: [folder, svgName(data.page.id)], text: renderDiagramSvg(data.page, data.shapes, data.edges, undefined, data.rows) },
    ]);
  },

  async apply(changes, context) {
    const api = context.api("diagram");
    const byFile = new Map(pagesOf(context).map((data) => [jsonName(data.page.id), data]));
    for (const change of changes) {
      if (change.path.length !== 2 || change.path[0] !== folder) continue;
      try {
        const data = change.kind === "changed" ? byFile.get(change.path[1]) : undefined;
        if (!data) throw new Error("Only changes of a page's .json are read back; pages are added in the app.");
        if (change.text === undefined) throw new Error("Too big to read.");
        if (!(await changedOnlyOnDisk(change, documentOf(data)))) throw new Error(changedInBoth);
        const removal = await applyPage(api, data, change.text);
        if (removal) context.confirmRemoval(removal);
        await context.adopt(change, undefined, true);
      } catch (e) {
        context.problem(change, (e as Error).message);
      }
    }
  },
};
