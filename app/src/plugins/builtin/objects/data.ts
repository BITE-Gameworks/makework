// What members do in an objects channel, as plain table reads and writes. The tables are a declared plugin's
// (manifest.json), which every member replays without running this code, so older apps keep them by installing the
// plugin's package from the workspace; the checks here run on the device making the change.
import { ApiRequestError, ShownError, type PluginClient } from "../../../api/client";
import type { ApiValue } from "../../../api/types";
import { encodeEmoji } from "../../../markdown/emoji";
import type { BatchOp } from "../../../system/declared";
import { createLive } from "../../live";
import {
  catalogFrom, isFileRef, isLinkKind, keyFrom, tables, type Catalog, type ExportFormat, type FieldConfig, type FieldKind, fieldKinds,
  type Value,
} from "./model";

type Row = Record<string, ApiValue>;
export type Read = (table: string, where: Record<string, ApiValue>) => Promise<Row[]>;
export type FieldValue = Value | null;

const maxName = 100;
const maxText = 100_000;
// An image's preview kept with a file value (core/files.ts makes them about 240 px).
const maxThumb = 60_000;
const maxLinks = 1000;
const validKey = /^[A-Za-z0-9_.-]{1,80}$/;
// Every object has a name of its own, so no field may take it (exports put it beside the fields).
const reservedField = "name";

const now = () => new Date().toISOString();
const nextZ = (rows: Row[]) => Math.max(0, ...rows.map((row) => Number(row.z) || 0)) + 1;

// The changes one action makes, sent as one commit (the declared plugin's `batch`), so the action happens whole or not
// at all and members see it as one change. Apps from before `batch` (this plugin's package, installed there) make
// them one at a time.
type Ref = { $id: number };
const batchMissing = new WeakSet<PluginClient>();

class Changes {
  private readonly ops: BatchOp[] = [];

  insert(table: string, values: Record<string, ApiValue | Ref>): Ref {
    this.ops.push({ kind: "insert", table, values });
    return { $id: this.ops.length - 1 };
  }

  update(table: string, values: Row, where: Row): void {
    this.ops.push({ kind: "update", table, values, where });
  }

  delete(table: string, where: Row): void {
    this.ops.push({ kind: "delete", table, where });
  }

  // The ids the inserts got, in order of the changes (null for the others).
  async send(api: PluginClient): Promise<(number | null)[]> {
    if (this.ops.length === 0) return [];
    if (!batchMissing.has(api)) {
      try {
        return (await api.call<{ ids: (number | null)[] }>("batch", { ops: JSON.stringify(this.ops) })).ids;
      } catch (e) {
        if (!(e instanceof ApiRequestError) || e.code !== "no_handler") throw e;
        batchMissing.add(api);
      }
    }
    const ids: (number | null)[] = [];
    const resolved = (values: Record<string, unknown> = {}) => Object.fromEntries(Object.entries(values).map(([key, value]) =>
      [key, value && typeof value === "object" ? ids[(value as Ref).$id] : value])) as Row;
    for (const op of this.ops) {
      if (op.kind === "insert") ids.push(await api.insert(op.table, resolved(op.values)));
      else {
        if (op.kind === "update") await api.update(op.table, resolved(op.values), resolved(op.where));
        else await api.delete(op.table, resolved(op.where));
        ids.push(null);
      }
    }
    return ids;
  }
}

export const emptyCatalog = (): Catalog => ({ format: "json5", types: [], fields: [], objects: [] });

export async function loadCatalog(read: Read, channelId: number): Promise<Catalog> {
  const where = { channel_id: channelId };
  const [settings, types, fields, objects, values, links] = await Promise.all([
    read(tables.settings, where), read(tables.types, where), read(tables.fields, where),
    read(tables.objects, where), read(tables.values, where), read(tables.links, where),
  ]);
  return catalogFrom({ settings: settings.sort((a, b) => Number(b.id) - Number(a.id))[0] ?? null, types, fields, objects, values, links });
}

export const readWith = (api: PluginClient): Read => (table, where) => api.read(table, where);

export const createCatalog = (api: PluginClient, channelId: number) =>
  createLive<Catalog>(api, emptyCatalog(), () => channelId, () => loadCatalog(readWith(api), channelId));

async function one(api: PluginClient, table: string, id: number, what: string): Promise<Row> {
  const [row] = await api.read(table, { id });
  if (!row) throw new ShownError(`That ${what} no longer exists.`);
  return row;
}

function name(value: string, what: string): string {
  const result = value.trim();
  if (!result || result.length > maxName) throw new ShownError(`${what} names are 1 to ${maxName} characters.`);
  return result;
}

const same = (a: unknown, b: string) => String(a ?? "").toLowerCase() === encodeEmoji(b).toLowerCase();

// ---- settings and types

export async function setFormat(api: PluginClient, channelId: number, format: ExportFormat): Promise<void> {
  const rows = await api.read(tables.settings, { channel_id: channelId });
  if (rows.length) await api.update(tables.settings, { format }, { channel_id: channelId });
  else await api.insert(tables.settings, { channel_id: channelId, format });
}

async function typeName(api: PluginClient, channelId: number, value: string, except?: number): Promise<string> {
  const result = name(value, "Type");
  if ((await api.read(tables.types, { channel_id: channelId })).some((t) => t.id !== except && same(t.name, result)))
    throw new ShownError(`There is already a type named '${result}'.`);
  return encodeEmoji(result);
}

export async function addType(api: PluginClient, channelId: number, value: string): Promise<{ id: number }> {
  const typeNameText = await typeName(api, channelId, value);
  const z = nextZ(await api.read(tables.types, { channel_id: channelId }));
  return { id: await api.insert(tables.types, { channel_id: channelId, name: typeNameText, color: "", z }) };
}

const maxIconSvg = 20_000;

// `icon` is { name, svg } from the icon search, or null to remove it.
export async function setType(api: PluginClient, typeId: number,
  changes: { name?: string; color?: string; icon?: { name: string; svg: string } | null }): Promise<void> {
  const row = await one(api, tables.types, typeId, "type");
  const values: Row = {};
  if (changes.name !== undefined) values.name = await typeName(api, Number(row.channel_id), changes.name, typeId);
  if (changes.color !== undefined) values.color = changes.color;
  if (changes.icon !== undefined) {
    const { name = "", svg = "" } = changes.icon ?? {};
    if (svg.length > maxIconSvg || (svg && !svg.trimStart().startsWith("<svg"))) throw new ShownError("That icon can't be used.");
    values.icon = name;
    values.icon_svg = svg;
  }
  if (!Object.keys(values).length) return;
  try {
    await api.update(tables.types, values, { id: typeId });
  } catch (e) {
    // The workspace's copy of the plugin is from before type icons: updating it adds their columns.
    if (changes.icon !== undefined && e instanceof ApiRequestError && e.message.startsWith("42703"))
      throw new ShownError("Type icons need a newer Objects plugin in this workspace. A member with Manage plugins permission can update it.", { cause: e });
    throw e;
  }
}

// The type with its fields and objects, and every link to those objects. Link fields elsewhere that pointed at the
// type take any type from then on.
export async function deleteType(api: PluginClient, typeId: number): Promise<void> {
  const row = await one(api, tables.types, typeId, "type");
  const changes = new Changes();
  changes.delete(tables.links, { target_type_id: typeId });
  changes.delete(tables.links, { type_id: typeId });
  changes.delete(tables.values, { type_id: typeId });
  changes.delete(tables.objects, { type_id: typeId });
  changes.delete(tables.fields, { type_id: typeId });
  for (const f of await api.read(tables.fields, { channel_id: Number(row.channel_id) })) {
    const config = parsedConfig(f.config);
    if (isLinkKind(f.kind) && config.target === typeId)
      changes.update(tables.fields, { config: JSON.stringify({ ...config, target: null }) }, { id: f.id });
  }
  changes.delete(tables.types, { id: typeId });
  await changes.send(api);
}

// ---- fields

function parsedConfig(value: ApiValue | undefined): FieldConfig {
  try { return JSON.parse(String(value ?? "{}")) as FieldConfig; }
  catch { return {}; }
}

function checkedConfig(config: FieldConfig): string {
  for (const key of ["min", "max", "step"] as const)
    if (config[key] !== undefined && !Number.isFinite(config[key])) throw new ShownError(`${key} must be a number.`);
  if (config.options !== undefined && (!Array.isArray(config.options) || config.options.some((o) => typeof o !== "string")))
    throw new ShownError("Options must be a list of text.");
  return JSON.stringify(config);
}

function checkedKind(kind: string): FieldKind {
  if (!(fieldKinds as readonly string[]).includes(kind)) throw new ShownError(`A field's kind is one of ${fieldKinds.join(", ")}.`);
  return kind as FieldKind;
}

async function fieldName(api: PluginClient, typeId: number, value: string, except?: number): Promise<string> {
  const result = name(value, "Field");
  if (result.toLowerCase() === reservedField) throw new ShownError("Every object has a name already; pick another field name.");
  if ((await api.read(tables.fields, { type_id: typeId })).some((f) => f.id !== except && same(f.name, result)))
    throw new ShownError(`This type already has a field named '${result}'.`);
  return encodeEmoji(result);
}

export async function addField(api: PluginClient, typeId: number, value: string, kind: FieldKind, config: FieldConfig = {}): Promise<{ id: number }> {
  const type = await one(api, tables.types, typeId, "type");
  const fieldNameText = await fieldName(api, typeId, value);
  const z = nextZ(await api.read(tables.fields, { type_id: typeId }));
  return { id: await api.insert(tables.fields, {
    channel_id: Number(type.channel_id), type_id: typeId, name: fieldNameText, kind: checkedKind(kind), config: checkedConfig(config), z,
  }) };
}

// A field whose kind changes keeps its values (they show again if it changes back); links are dropped when it stops
// holding links, and values when it starts.
export async function setField(api: PluginClient, fieldId: number, changes: { name?: string; kind?: FieldKind; config?: FieldConfig; z?: number }): Promise<void> {
  const row = await one(api, tables.fields, fieldId, "field");
  const values: Row = {};
  if (changes.name !== undefined) values.name = await fieldName(api, Number(row.type_id), changes.name, fieldId);
  if (changes.config !== undefined) values.config = checkedConfig(changes.config);
  if (changes.z !== undefined) values.z = changes.z;
  const batch = new Changes();
  if (changes.kind !== undefined && changes.kind !== row.kind) {
    values.kind = checkedKind(changes.kind);
    if (isLinkKind(row.kind) && !isLinkKind(changes.kind)) batch.delete(tables.links, { field_id: fieldId });
    if (!isLinkKind(row.kind) && isLinkKind(changes.kind)) batch.delete(tables.values, { field_id: fieldId });
  }
  if (Object.keys(values).length) batch.update(tables.fields, values, { id: fieldId });
  await batch.send(api);
}

export async function deleteField(api: PluginClient, fieldId: number): Promise<void> {
  const changes = new Changes();
  changes.delete(tables.values, { field_id: fieldId });
  changes.delete(tables.links, { field_id: fieldId });
  changes.delete(tables.fields, { id: fieldId });
  await changes.send(api);
}

// ---- objects

async function takenKeys(api: PluginClient, channelId: number, except?: number): Promise<Set<string>> {
  return new Set((await api.read(tables.objects, { channel_id: channelId })).filter((o) => o.id !== except).map((o) => String(o.key).toLowerCase()));
}

async function freeKey(api: PluginClient, channelId: number, wanted: string): Promise<string> {
  const taken = await takenKeys(api, channelId);
  if (!taken.has(wanted.toLowerCase())) return wanted;
  for (let n = 2; ; n++) if (!taken.has(`${wanted}_${n}`.toLowerCase())) return `${wanted}_${n}`;
}

export async function addObject(api: PluginClient, typeId: number, value: string): Promise<{ id: number; key: string }> {
  const type = await one(api, tables.types, typeId, "type");
  const channelId = Number(type.channel_id);
  const objectName = name(value, "Object");
  const key = await freeKey(api, channelId, keyFrom(objectName));
  const at = now();
  const id = await api.insert(tables.objects, {
    channel_id: channelId, type_id: typeId, key, name: encodeEmoji(objectName), created_at: at, updated_at: at,
  });
  return { id, key };
}

export async function setObject(api: PluginClient, objectId: number, changes: { name?: string; key?: string }): Promise<void> {
  const row = await one(api, tables.objects, objectId, "object");
  const values: Row = {};
  if (changes.name !== undefined) values.name = encodeEmoji(name(changes.name, "Object"));
  if (changes.key !== undefined) {
    const key = changes.key.trim();
    if (!validKey.test(key)) throw new ShownError("Keys are 1 to 80 letters, digits, '_', '.' or '-'.");
    if ((await takenKeys(api, Number(row.channel_id), objectId)).has(key.toLowerCase())) throw new ShownError(`Another object already has the key '${key}'.`);
    values.key = key;
  }
  if (Object.keys(values).length) await api.update(tables.objects, { ...values, updated_at: now() }, { id: objectId });
}

export async function duplicateObject(api: PluginClient, objectId: number): Promise<{ id: number; key: string }> {
  const row = await one(api, tables.objects, objectId, "object");
  const channelId = Number(row.channel_id);
  const copyName = `${String(row.name)} copy`.slice(0, maxName);
  const key = await freeKey(api, channelId, keyFrom(copyName));
  const at = now();
  const changes = new Changes();
  const copy = changes.insert(tables.objects, { channel_id: channelId, type_id: row.type_id, key, name: copyName, created_at: at, updated_at: at });
  for (const v of await api.read(tables.values, { object_id: objectId }))
    changes.insert(tables.values, { channel_id: channelId, type_id: v.type_id, object_id: copy, field_id: v.field_id, value: v.value, updated_at: at });
  for (const l of await api.read(tables.links, { object_id: objectId }))
    changes.insert(tables.links, {
      channel_id: channelId, type_id: l.type_id, object_id: copy, field_id: l.field_id, target_id: l.target_id, target_type_id: l.target_type_id, z: l.z,
    });
  const id = (await changes.send(api))[0]!;
  return { id, key };
}

// Objects with their values and the links to and from them.
export async function deleteObjects(api: PluginClient, objectIds: number[]): Promise<void> {
  const changes = new Changes();
  for (const id of objectIds) {
    changes.delete(tables.links, { target_id: id });
    changes.delete(tables.links, { object_id: id });
    changes.delete(tables.values, { object_id: id });
    changes.delete(tables.objects, { id });
  }
  await changes.send(api);
}

// ---- values and links

function stored(field: Row, value: Value): string {
  if (field.kind === "file") {
    if (!isFileRef(value)) throw new ShownError(`${field.name} must be a file.`);
    const { url, name, mime, size, thumb } = value;
    if (name.length > 255 || (thumb && thumb.length > maxThumb)) throw new ShownError(`${field.name} can't hold that file.`);
    return JSON.stringify({ url, name: encodeEmoji(name), mime, size, thumb: thumb ?? null });
  }
  if (field.kind === "number") {
    if (typeof value !== "number" || !Number.isFinite(value)) throw new ShownError(`${field.name} must be a number.`);
  } else if (field.kind === "bool") {
    if (typeof value !== "boolean") throw new ShownError(`${field.name} must be yes or no.`);
  } else if (typeof value !== "string" || value.length > maxText) {
    throw new ShownError(`${field.name} must be text of at most ${maxText} characters.`);
  }
  return JSON.stringify(typeof value === "string" ? encodeEmoji(value) : value);
}

// Sets field values of one object by field id; null takes the field's default again.
export async function setValues(api: PluginClient, objectId: number, changes: Record<number, FieldValue>): Promise<void> {
  const object = await one(api, tables.objects, objectId, "object");
  const fields = new Map((await api.read(tables.fields, { type_id: Number(object.type_id) })).map((f) => [f.id, f]));
  const existing = new Map((await api.read(tables.values, { object_id: objectId })).map((v) => [Number(v.field_id), v]));
  const at = now();
  const batch = new Changes();
  let changed = false;
  for (const [fieldId, value] of Object.entries(changes)) {
    const field = fields.get(Number(fieldId));
    if (!field) throw new ShownError("That field is not one of this object's.");
    if (isLinkKind(field.kind)) throw new ShownError(`${field.name} holds links.`);
    const before = existing.get(field.id);
    if (value === null) {
      if (before) batch.delete(tables.values, { id: before.id });
      changed ||= !!before;
      continue;
    }
    const text = stored(field, value);
    if (before?.value === text) continue;
    if (before) batch.update(tables.values, { value: text, updated_at: at }, { id: before.id });
    else batch.insert(tables.values, {
      channel_id: Number(object.channel_id), type_id: Number(object.type_id), object_id: objectId, field_id: field.id, value: text, updated_at: at,
    });
    changed = true;
  }
  if (!changed) return;
  batch.update(tables.objects, { updated_at: at }, { id: objectId });
  await batch.send(api);
}

// The objects a link field points at, in order (a single link takes at most one).
export async function setLinks(api: PluginClient, objectId: number, fieldId: number, targets: number[]): Promise<void> {
  const object = await one(api, tables.objects, objectId, "object");
  const field = await one(api, tables.fields, fieldId, "field");
  if (field.type_id !== object.type_id) throw new ShownError("That field is not one of this object's.");
  if (!isLinkKind(field.kind)) throw new ShownError(`${field.name} doesn't hold links.`);
  const ids = [...new Set(targets)];
  if (ids.length > (field.kind === "link" ? 1 : maxLinks))
    throw new ShownError(field.kind === "link" ? `${field.name} links to one object at most.` : `At most ${maxLinks} links.`);
  const wanted = parsedConfig(field.config).target ?? null;
  const objects = new Map((await api.read(tables.objects, { channel_id: Number(object.channel_id) })).map((o) => [o.id, o]));
  for (const id of ids) {
    const target = objects.get(id);
    if (!target) throw new ShownError("A linked object no longer exists.");
    if (wanted !== null && target.type_id !== wanted) throw new ShownError(`${target.name} is not of the type ${field.name} links to.`);
  }
  const before = (await api.read(tables.links, { object_id: objectId, field_id: fieldId })).sort((a, b) => Number(a.z) - Number(b.z));
  if (before.length === ids.length && before.every((l, i) => l.target_id === ids[i])) return;
  const changes = new Changes();
  changes.delete(tables.links, { object_id: objectId, field_id: fieldId });
  for (const [z, id] of ids.entries())
    changes.insert(tables.links, {
      channel_id: Number(object.channel_id), type_id: Number(object.type_id), object_id: objectId, field_id: fieldId,
      target_id: id, target_type_id: Number(objects.get(id)!.type_id), z,
    });
  changes.update(tables.objects, { updated_at: now() }, { id: objectId });
  await changes.send(api);
}
