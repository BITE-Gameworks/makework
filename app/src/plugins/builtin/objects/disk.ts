// An objects channel on disk: each type as Type.json5 (or .json), its objects by key. Values, names and links changed
// there are changed in the channel, new keys become objects, and objects taken out are deleted once someone says so.
import type { ApiValue } from "../../../api/types";
import { changedInBoth, changedOnlyOnDisk, stableJson } from "../../diskKit";
import type { DiskChange, DiskContext, DiskEntry, DiskLayout } from "../../types";
import { addObject, deleteObjects, setLinks, setObject, setValues, validKey, type FieldValue } from "./data";
import { parseJson5 } from "./json5";
import { catalogFrom, exportText, exportTree, fieldsOf, isLinkKind, tables, type Field, type ObjectType } from "./model";

type Rows = Record<string, ApiValue>[];
type Tree = Record<string, unknown>;
const safeName = (value: string) => value.replace(/[\\/:*?"<>|]/g, "-").trim() || "Type";
const isTree = (value: unknown): value is Tree => !!value && typeof value === "object" && !Array.isArray(value);

function layout(context: DiskContext) {
  const rows = (table: string) => context.rows("objects", table) as Rows;
  const catalog = catalogFrom({
    settings: rows(tables.settings).sort((a, b) => Number(b.id) - Number(a.id))[0] ?? null,
    types: rows(tables.types), fields: rows(tables.fields), objects: rows(tables.objects),
    values: rows(tables.values), links: rows(tables.links),
  });
  const files = catalog.types.map((type) => ({
    type, file: `${context.name([], `type:${type.id}`, safeName(type.name))}.${catalog.format}`, text: exportText(catalog, catalog.format, [type.id]),
  }));
  return { catalog, files };
}

function objectsIn(text: string, typeName: string): Record<string, Tree> {
  const root = parseJson5(text);
  const objects = isTree(root) ? root[typeName] : undefined;
  if (!isTree(objects)) throw new Error(`Its objects belong under "${typeName}". Types are renamed in the app.`);
  for (const [key, object] of Object.entries(objects)) if (!isTree(object)) throw new Error(`"${key}" must be an object with fields.`);
  return objects as Record<string, Tree>;
}

interface Edit {
  type: ObjectType;
  fields: Map<string, Field>;
  disk: Record<string, Tree>;
  before: Record<string, Tree>;
  change: DiskChange;
}

const linkedKeys = (value: unknown): string[] => (value === null ? [] : Array.isArray(value) ? value.map(String) : [String(value)]);

// What an object's line changes: its fields that differ from what the app wrote.
const changedFields = ({ before, disk }: Edit, key: string) => Object.entries(disk[key])
  .filter(([name, value]) => name !== "name" && !(before[key] && stableJson(value) === stableJson(before[key][name])));

// The first thing that can't be taken in, so a file is taken as a whole or not at all.
function mistakeIn(edit: Edit, keyTypes: Map<string, number>): string | null {
  for (const [key, object] of Object.entries(edit.disk)) {
    if (!edit.before[key]) {
      if (!validKey.test(key)) return `"${key}" can't be a key: use 1 to 80 letters, digits, "_", "." or "-".`;
      if (keyTypes.get(key) !== edit.type.id) return `Another object already has the key "${key}".`;
    }
    if (object.name !== undefined && (typeof object.name !== "string" || !object.name.trim())) return `${key}: name must be text.`;
    for (const [name, value] of changedFields(edit, key)) {
      const field = edit.fields.get(name);
      if (!field) return `${key}: ${edit.type.name} has no field "${name}". Add it in the app first.`;
      if (field.kind === "file") return `${key}: ${name} holds a file, which is picked in the app.`;
      if (isLinkKind(field.kind)) {
        const keys = linkedKeys(value);
        if (field.kind === "link" && keys.length > 1) return `${key}: ${name} links to one object at most.`;
        for (const linked of keys) {
          const type = keyTypes.get(linked);
          if (type === undefined) return `${key}: ${name} links to "${linked}", which isn't an object here.`;
          if (field.config.target != null && type !== field.config.target) return `${key}: "${linked}" isn't of the type ${name} links to.`;
        }
      } else {
        const wanted = field.kind === "number" ? "number" : field.kind === "bool" ? "boolean" : "string";
        if (typeof value !== wanted) return `${key}: ${name} must be ${{ number: "a number", boolean: "true or false", string: "text" }[wanted]}.`;
      }
    }
  }
  return null;
}

export const objectsDisk: DiskLayout = {
  about: "Each type of object as `Type.json5` (or `.json`, as the channel is set), its objects by key, for a game or tool to read. "
    + "Edits are taken back: changed values, names and links (by key), and new keys as new objects. Objects taken out are deleted after someone "
    + "confirms it in the app. Types, fields and files in fields are changed in the app; comments in the file are not kept.",
  entries(context): DiskEntry[] {
    return layout(context).files.map(({ file, text }) => ({ path: [file], text }));
  },

  async apply(changes, context) {
    const api = context.api("objects");
    const { catalog, files } = layout(context);
    const byFile = new Map(files.map((f) => [f.file.toLowerCase(), f]));
    let edits: Edit[] = [];
    for (const change of changes) {
      if (change.path.length !== 1 || !/\.json5?$/i.test(change.path[0])) continue;
      try {
        const found = change.kind === "changed" ? byFile.get(change.path[0].toLowerCase()) : undefined;
        if (!found) throw new Error("Types are added and renamed in the app.");
        if (change.text === undefined) throw new Error("Too big to read.");
        if (!(await changedOnlyOnDisk(change, found.text))) throw new Error(changedInBoth);
        edits.push({
          type: found.type, fields: new Map(fieldsOf(catalog, found.type.id).map((f) => [f.name, f])), disk: objectsIn(change.text, found.type.name),
          before: exportTree(catalog, [found.type.id])[found.type.name] ?? {}, change,
        });
      } catch (e) {
        context.problem(change, (e as Error).message);
      }
    }

    // Which type has each key, those new on disk included (the first one to use a key has it).
    const keyTypes = new Map(catalog.objects.map((o) => [o.key, o.typeId]));
    for (const { type, disk } of edits) for (const key of Object.keys(disk)) if (!keyTypes.has(key)) keyTypes.set(key, type.id);
    edits = edits.filter((edit) => {
      const mistake = mistakeIn(edit, keyTypes);
      if (mistake) context.problem(edit.change, mistake);
      return !mistake;
    });

    // New objects of every file come first, so links to them work.
    const ids = new Map(catalog.objects.map((o) => [o.key, o.id]));
    for (const { type, disk, before } of edits)
      for (const [key, object] of Object.entries(disk)) {
        if (before[key]) continue;
        const made = await addObject(api, type.id, String(object.name ?? key));
        if (made.key !== key) await setObject(api, made.id, { key });
        ids.set(key, made.id);
      }

    for (const edit of edits) {
      const { disk, before, fields, change } = edit;
      try {
        for (const [key, object] of Object.entries(disk)) {
          const id = ids.get(key)!;
          if (before[key] && object.name !== undefined && object.name !== before[key].name) await setObject(api, id, { name: String(object.name) });
          const values: Record<number, FieldValue> = {};
          for (const [name, value] of changedFields(edit, key)) {
            const field = fields.get(name)!;
            if (isLinkKind(field.kind)) await setLinks(api, id, field.id, linkedKeys(value).map((k) => {
              const target = ids.get(k);
              if (target === undefined) throw new Error(`${key}: "${k}" wasn't added.`);
              return target;
            }));
            else values[field.id] = value as FieldValue;
          }
          if (Object.keys(values).length) await setValues(api, id, values);
        }
      } catch (e) {
        context.problem(change, (e as Error).message);
        continue;
      }
      const gone = Object.keys(before).filter((key) => !disk[key]);
      if (gone.length) context.confirmRemoval({
        what: gone.length === 1 ? `The object "${gone[0]}" was` : `${gone.length} objects were`,
        remove: () => deleteObjects(api, gone.map((key) => ids.get(key)!)),
      });
      await context.adopt(change, undefined, true);
    }
  },
};
