// An objects channel's data as plain values, shared by the view, the readable folder, agents and exports.
import type { ApiValue } from "../../../api/types";
import { decodeEmoji } from "../../../markdown/emoji";
import { compareText } from "../../../core/text";

export const fieldKinds = ["text", "longtext", "number", "bool", "choice", "link", "links", "file"] as const;
export type FieldKind = typeof fieldKinds[number];
export type ExportFormat = "json5" | "json";

// The plugin's tables (manifest.json): every row carries its channel_id, and values and links their object's type,
// so a type or channel is cleared with a few deletes.
export const tables = {
  settings: "makework_objects_settings",
  types: "makework_objects_types",
  fields: "makework_objects_fields",
  objects: "makework_objects_objects",
  values: "makework_objects_values",
  links: "makework_objects_links",
} as const;

export const isLinkKind = (kind: unknown) => kind === "link" || kind === "links";

// A file kept in the channel's content: `url` is its mwc: ref, `thumb` a small preview of an image (a data URL), shown
// while the content isn't on this device.
export interface FileRef {
  url: string;
  name: string;
  mime: string;
  size: number;
  thumb?: string | null;
}

export type Value = string | number | boolean | FileRef;

export const isFileRef = (value: unknown): value is FileRef =>
  !!value && typeof value === "object" && typeof (value as FileRef).url === "string" && /^mwc:[a-f0-9]{64}$/.test((value as FileRef).url);
export const isImage = (file: FileRef) => file.mime.startsWith("image/");

// A key an exported object goes by: lowercase letters, digits and underscores, from its name.
export function keyFrom(name: string): string {
  const key = name.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "_");
  return key.replace(/^_+|_+$/g, "").slice(0, 60) || "object";
}

// A stored value as a field of this kind shows it, or undefined when it doesn't fit (a field changed kind after the
// value was set; the value stays, so changing the kind back brings it back).
export function convertValue(value: unknown, kind: FieldKind): Value | undefined {
  if (value === null || value === undefined) return undefined;
  if (kind === "file") return isFileRef(value) ? {
    url: value.url, name: decodeEmoji(String(value.name ?? "file")), mime: String(value.mime ?? ""), size: Number(value.size) || 0,
    thumb: typeof value.thumb === "string" && value.thumb.startsWith("data:image/") ? value.thumb : null,
  } : undefined;
  if (typeof value === "object") return undefined;
  if (kind === "number") {
    if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
    if (typeof value === "boolean") return Number(value);
    const n = Number(String(value).trim());
    return String(value).trim() !== "" && Number.isFinite(n) ? n : undefined;
  }
  if (kind === "bool") {
    if (typeof value === "boolean") return value;
    const text = String(value).trim().toLowerCase();
    return ["true", "yes", "1"].includes(text) ? true : ["false", "no", "0"].includes(text) ? false : undefined;
  }
  if (isLinkKind(kind)) return undefined;
  return String(value);
}

type Row = Record<string, ApiValue>;

export interface ObjectType {
  id: number;
  name: string;
  color: string;
  // An Iconify name ("set:name") and its SVG markup, kept with the type so it shows offline; empty for none.
  icon: string;
  iconSvg: string;
  z: number;
}

export interface FieldConfig {
  default?: string | number | boolean;
  min?: number;
  max?: number;
  step?: number;
  options?: string[];
  // The type a link field points at; null or absent: any type.
  target?: number | null;
}

export interface Field {
  id: number;
  typeId: number;
  name: string;
  kind: FieldKind;
  config: FieldConfig;
  z: number;
}

export interface DataObject {
  id: number;
  typeId: number;
  key: string;
  name: string;
  authorId: number;
  createdAt: string;
  updatedAt: string;
  // By field id.
  values: Record<number, Value>;
  links: Record<number, number[]>;
}

export interface Catalog {
  format: ExportFormat;
  types: ObjectType[];
  fields: Field[];
  objects: DataObject[];
}

export interface CatalogRows {
  // The newest settings row wins (two members may have made one at once).
  settings: Row | null;
  types: Row[];
  fields: Row[];
  objects: Row[];
  values: Row[];
  links: Row[];
}

export const kindLabels: Record<FieldKind, string> = {
  text: "Text", longtext: "Long text", number: "Number", bool: "Yes or no", choice: "Choice", link: "Link", links: "Links", file: "File",
};

const parsed = <T>(value: ApiValue | undefined, fallback: T): T => {
  try { return value == null ? fallback : JSON.parse(String(value)) as T; }
  catch { return fallback; }
};

const byPlace = <T extends { z: number; id: number }>(a: T, b: T) => a.z - b.z || a.id - b.id;

export function catalogFrom(rows: CatalogRows): Catalog {
  const objects = new Map<number, DataObject>();
  for (const o of rows.objects) objects.set(Number(o.id), {
    id: Number(o.id), typeId: Number(o.type_id), key: String(o.key ?? ""), name: decodeEmoji(String(o.name ?? "")),
    authorId: Number(o.author_id), createdAt: String(o.created_at ?? ""), updatedAt: String(o.updated_at ?? ""), values: {}, links: {},
  });
  const fields = rows.fields.map((f) => ({
    id: Number(f.id), typeId: Number(f.type_id), name: decodeEmoji(String(f.name ?? "")),
    kind: ((fieldKinds as readonly string[]).includes(String(f.kind)) ? f.kind : "text") as FieldKind,
    config: parsed<FieldConfig>(f.config, {}), z: Number(f.z),
  })).sort(byPlace);
  const fieldById = new Map(fields.map((f) => [f.id, f]));
  for (const v of rows.values) {
    const field = fieldById.get(Number(v.field_id));
    const target = objects.get(Number(v.object_id));
    const raw = parsed<unknown>(v.value, null);
    const value = field && convertValue(typeof raw === "string" ? decodeEmoji(raw) : raw, field.kind);
    if (target && field?.typeId === target.typeId && value !== undefined) target.values[field.id] = value;
  }
  const links = [...rows.links].sort((a, b) => Number(a.z) - Number(b.z) || Number(a.id) - Number(b.id));
  for (const l of links) {
    const field = fieldById.get(Number(l.field_id));
    const target = objects.get(Number(l.object_id));
    if (!target || !field || !isLinkKind(field.kind) || !objects.has(Number(l.target_id))) continue;
    const list = (target.links[field.id] ??= []);
    if (!list.includes(Number(l.target_id)) && (field.kind === "links" || list.length === 0)) list.push(Number(l.target_id));
  }
  return {
    format: rows.settings?.format === "json" ? "json" : "json5",
    types: rows.types.map((t) => ({ id: Number(t.id), name: decodeEmoji(String(t.name ?? "")), color: String(t.color ?? ""),
      icon: String(t.icon ?? ""), iconSvg: String(t.icon_svg ?? ""), z: Number(t.z) })).sort(byPlace),
    fields,
    objects: [...objects.values()].sort((a, b) => compareText(a.name, b.name) || a.id - b.id),
  };
}

export const fieldsOf = (catalog: Catalog, typeId: number) => catalog.fields.filter((f) => f.typeId === typeId);

// The value an object shows and exports for a field: its own, else the field's default, else the kind's.
export function valueOf(object: DataObject, field: Field): Value {
  const own = object.values[field.id];
  if (own !== undefined) return own;
  if (field.config.default !== undefined) return field.config.default;
  if (field.kind === "number") return 0;
  if (field.kind === "bool") return false;
  if (field.kind === "choice") return field.config.options?.[0] ?? "";
  return "";
}

// ---- export

const identifier = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

function json5(value: unknown, indent: string): string {
  if (value === null || value === undefined) return "null";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "null";
  if (typeof value !== "object") return JSON.stringify(value);
  const inner = `${indent}  `;
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    const items = value.map((v) => json5(v, inner));
    const line = `[${items.join(", ")}]`;
    return line.length <= 80 && !line.includes("\n") ? line : `[\n${items.map((i) => `${inner}${i},`).join("\n")}\n${indent}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0) return "{}";
  return `{\n${entries.map(([k, v]) => `${inner}${identifier.test(k) ? k : JSON.stringify(k)}: ${json5(v, inner)},`).join("\n")}\n${indent}}`;
}

// Every object of the types (all by default) by type name, then by key: { Item: { iron_sword: { name, damage } } }.
// Links name the objects they point at by key.
export function exportTree(catalog: Catalog, typeIds?: number[]): Record<string, Record<string, Record<string, unknown>>> {
  const keys = new Map(catalog.objects.map((o) => [o.id, o.key]));
  const tree: Record<string, Record<string, Record<string, unknown>>> = {};
  for (const type of catalog.types) {
    if (typeIds && !typeIds.includes(type.id)) continue;
    const fields = fieldsOf(catalog, type.id);
    const objects: Record<string, Record<string, unknown>> = {};
    for (const object of catalog.objects.filter((o) => o.typeId === type.id).sort((a, b) => compareText(a.key, b.key))) {
      const out: Record<string, unknown> = { name: object.name };
      for (const field of fields) {
        const linked = (object.links[field.id] ?? []).map((id) => keys.get(id)).filter((k) => k !== undefined);
        const value = valueOf(object, field);
        out[field.name] = field.kind === "links" ? linked : field.kind === "link" ? linked[0] ?? null
          : field.kind === "file" ? (isFileRef(value) ? value.name : null) : value;
      }
      objects[object.key] = out;
    }
    tree[type.name] = objects;
  }
  return tree;
}

export function exportText(catalog: Catalog, format: ExportFormat, typeIds?: number[]): string {
  const tree = exportTree(catalog, typeIds);
  return `${format === "json" ? JSON.stringify(tree, null, 2) : json5(tree, "")}\n`;
}

// ---- search

// The words of a search; quotes keep spaces in one word ("hit points">10).
function words(query: string): string[] {
  const out: string[] = [];
  let word = "";
  let quoted = false;
  for (const char of query) {
    if (char === '"') quoted = !quoted;
    else if (!quoted && /\s/.test(char)) {
      if (word) out.push(word);
      word = "";
    } else word += char;
  }
  if (word) out.push(word);
  return out;
}

// A search after a field was renamed: conditions on it go by the new name.
export function renamedInQuery(query: string, from: string, to: string): string {
  const name = from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const next = /\s/.test(to) ? `"${to}"` : to;
  return query.replace(new RegExp(`(^|\\s)(?:"${name}"|${name})(?=:|>=|<=|!=|>|<|=)`, "gi"), (_, before: string) => before + next);
}

const condition = /^([^:<>=!]+)(:|>=|<=|!=|>|<|=)(.*)$/;

function compare(actual: unknown, op: string, wanted: string): boolean {
  const number = Number(wanted);
  if (op === ":" ) return typeof actual === "number" || typeof actual === "boolean"
    ? String(actual).toLowerCase() === wanted.toLowerCase() : String(actual).toLowerCase().includes(wanted.toLowerCase());
  if (op === "=" || op === "!=") {
    const same = typeof actual === "number" ? actual === number : String(actual).toLowerCase() === wanted.toLowerCase();
    return op === "=" ? same : !same;
  }
  if (typeof actual !== "number" || wanted.trim() === "" || !Number.isFinite(number)) return false;
  return op === ">" ? actual > number : op === "<" ? actual < number : op === ">=" ? actual >= number : actual <= number;
}

// A test for objects: free words match the name, key, type and text, link and choice values; `field:text`,
// `field=value`, `field>3` (also <, >=, <=, !=) test one field. `type:`, `name:` and `key:` test those.
export function objectMatcher(catalog: Catalog, query: string): (object: DataObject) => boolean {
  const tests = words(query.trim());
  if (tests.length === 0) return () => true;
  const fields = new Map<number, Field[]>();
  for (const f of catalog.fields) fields.set(f.typeId, [...(fields.get(f.typeId) ?? []), f]);
  const types = new Map(catalog.types.map((t) => [t.id, t.name]));
  const names = new Map(catalog.objects.map((o) => [o.id, o]));
  const shown = (object: DataObject, field: Field): unknown[] => field.kind === "link" || field.kind === "links"
    ? (object.links[field.id] ?? []).flatMap((id) => [names.get(id)?.name ?? "", names.get(id)?.key ?? ""])
    : [textOf(valueOf(object, field))];
  return (object) => tests.every((word) => {
    const own = fields.get(object.typeId) ?? [];
    const match = condition.exec(word);
    if (match) {
      const [, name, op, wanted] = match;
      const lower = name.trim().toLowerCase();
      if (lower === "type") return compare(types.get(object.typeId) ?? "", op, wanted);
      if (lower === "name") return compare(object.name, op, wanted);
      if (lower === "key") return compare(object.key, op, wanted);
      const field = own.find((f) => f.name.toLowerCase() === lower);
      if (field) return shown(object, field).some((value) => compare(value, op, wanted));
    }
    const text = word.toLowerCase();
    return [object.name, object.key, types.get(object.typeId) ?? "",
      ...own.filter((f) => f.kind !== "number" && f.kind !== "bool").flatMap((f) => shown(object, f))]
      .some((value) => String(value).toLowerCase().includes(text));
  });
}

// A value as text: a file by its name.
export const textOf = (value: Value): string | number | boolean => (isFileRef(value) ? value.name : value);

// Orders objects by a column of the list: name, type, key or a field (by id); links by the names they point at.
export type SortColumn = "name" | "type" | "key" | number;
export function objectSorter(catalog: Catalog, column: SortColumn, descending: boolean): (a: DataObject, b: DataObject) => number {
  const types = new Map(catalog.types.map((t) => [t.id, t.name]));
  const names = new Map(catalog.objects.map((o) => [o.id, o.name]));
  const field = typeof column === "number" ? catalog.fields.find((f) => f.id === column) : undefined;
  const key = (o: DataObject): string | number | boolean => {
    if (column === "name") return o.name;
    if (column === "type") return types.get(o.typeId) ?? "";
    if (column === "key") return o.key;
    if (!field || field.typeId !== o.typeId) return "";
    if (isLinkKind(field.kind)) return (o.links[field.id] ?? []).map((id) => names.get(id) ?? "").join(", ");
    return textOf(valueOf(o, field));
  };
  const sign = descending ? -1 : 1;
  return (a, b) => {
    const x = key(a), y = key(b);
    const order = typeof x === "number" && typeof y === "number" ? x - y
      : typeof x === "boolean" && typeof y === "boolean" ? Number(x) - Number(y) : compareText(String(x), String(y));
    return order * sign || compareText(a.name, b.name) || a.id - b.id;
  };
}

// Objects that link to this one, with the field they link through.
export function backlinks(catalog: Catalog, objectId: number): { object: DataObject; field: Field }[] {
  const fields = new Map(catalog.fields.map((f) => [f.id, f]));
  return catalog.objects.flatMap((object) => Object.entries(object.links)
    .filter(([, targets]) => targets.includes(objectId))
    .flatMap(([fieldId]) => {
      const field = fields.get(Number(fieldId));
      return field ? [{ object, field }] : [];
    }));
}

// Every object is an export, drawn as its card.
export function objectExports(catalog: Catalog): { id: number; name: string; kinds: "image"[] }[] {
  return catalog.objects.map((o) => ({ id: o.id, name: o.name, kinds: ["image"] }));
}
