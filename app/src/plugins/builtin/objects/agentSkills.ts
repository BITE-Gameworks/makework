// Agent skills of objects channels.
import { decodeEmoji } from "../../../markdown/emoji";
import { claimOrBusy } from "../../../agents/locks";
import { clip, findChannel, rowsOfChannels } from "../../../agents/skillKit";
import type { AgentIndexer, AgentSkill, BotContext } from "../../types";
import type { ApiValue } from "../../../api/types";
import { addField, addObject, addType, deleteObjects, loadCatalog, setLinks, setValues } from "./data";
import {
  exportText, fieldKinds, fieldsOf, isLinkKind, tables, type Catalog, type DataObject, type Field, type FieldKind,
} from "./model";

const lower = (value: unknown) => String(value ?? "").trim().toLowerCase();

const catalogOf = (context: BotContext, channelId: number): Promise<Catalog> =>
  loadCatalog((table, where) => context.read("objects", table, where) as Promise<Record<string, ApiValue>[]>, channelId);

function typeOf(catalog: Catalog, name: string) {
  const type = catalog.types.find((t) => lower(t.name) === lower(name));
  if (!type) throw new Error(`No type '${name}'. Types: ${catalog.types.map((t) => t.name).join(", ") || "none"}.`);
  return type;
}

function objectOf(catalog: Catalog, name: string): DataObject {
  const found = catalog.objects.filter((o) => lower(o.key) === lower(name) || lower(o.name) === lower(name));
  if (found.length === 1) return found[0];
  if (found.length > 1) throw new Error(`Several objects are named '${name}'; use a key: ${found.map((o) => o.key).join(", ")}.`);
  throw new Error(`No object named '${name}'.`);
}

type Planned =
  | { field: Field; links: number[]; text: string }
  | { field: Field; value: string | number | boolean | null; text: string };

const escapePattern = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// "field = value" lines. A ; also starts a new one, but only before a field's name and "=", so text values keep theirs.
// Link fields take names or keys separated by commas. Everything is checked before anything is written.
function planValues(catalog: Catalog, typeId: number, owner: string, text: string): Planned[] {
  const fields = fieldsOf(catalog, typeId);
  const names = fields.map((f) => escapePattern(f.name)).join("|");
  const nextField = names ? new RegExp(`;(?=\\s*(?:${names})\\s*=)`, "i") : null;
  const lines = text.split("\n").flatMap((line) => (nextField ? line.split(nextField) : [line]));
  return lines.map((l) => l.trim()).filter(Boolean).map((line): Planned => {
    const at = line.indexOf("=");
    if (at < 1) throw new Error(`'${line}' is not field = value.`);
    const name = line.slice(0, at).trim();
    const raw = line.slice(at + 1).trim();
    const field = fields.find((f) => lower(f.name) === lower(name));
    if (!field) throw new Error(`${owner} has no field '${name}'. Fields: ${fields.map((f) => f.name).join(", ") || "none"}.`);
    if (field.kind === "file") throw new Error(`${field.name} holds a file, which only a member can add.`);
    const text = `${field.name} = ${raw}`;
    if (isLinkKind(field.kind)) return { field, links: raw ? raw.split(",").map((n) => objectOf(catalog, n.trim()).id) : [], text };
    if (raw === "") return { field, value: null, text };
    if (field.kind === "number") {
      if (!Number.isFinite(Number(raw))) throw new Error(`${field.name} takes a number.`);
      return { field, value: Number(raw), text };
    }
    if (field.kind === "bool") return { field, value: ["true", "yes", "1"].includes(lower(raw)), text };
    return { field, value: raw, text };
  });
}

async function writeValues(context: BotContext, objectId: number, planned: Planned[]): Promise<string[]> {
  const api = context.write("objects");
  const values: Record<number, string | number | boolean | null> = {};
  for (const p of planned) {
    if ("links" in p) await setLinks(api, objectId, p.field.id, p.links);
    else values[p.field.id] = p.value;
  }
  if (Object.keys(values).length) await setValues(api, objectId, values);
  return planned.map((p) => p.text);
}

export const objectsSkills: AgentSkill[] = [{
  name: "objects_read",
  description: "Reads the objects of an objects channel as JSON5, by type and key (type may be empty for every type). Also lists the types and their fields.",
  args: { channel: "string", type: "string" },
  permissions: ["read:objects"], channelType: "objects",
  async run(context, args) {
    const channel = await findChannel(context, String(args.channel), "objects");
    const catalog = await catalogOf(context, channel.id);
    if (catalog.types.length === 0) return `#${channel.name} has no types yet.`;
    const type = String(args.type).trim() ? typeOf(catalog, String(args.type)) : null;
    const schema = catalog.types.filter((t) => !type || t.id === type.id).map((t) =>
      `${t.name}: ${fieldsOf(catalog, t.id).map((f) => `${f.name} (${f.kind}${f.config.options ? `: ${f.config.options.join("|")}` : ""})`).join(", ") || "no fields"}`);
    return clip(`Types and fields:\n${schema.join("\n")}\n\n${exportText(catalog, "json5", type ? [type.id] : undefined)}`, 8000);
  },
}, {
  name: "objects_define_type",
  description: `Makes a type of object in an objects channel, or adds fields to one. fields has one "name: kind" per line; kinds: ${fieldKinds.join(", ")}. A choice takes options after the kind (rarity: choice common|rare|epic); a link or links names the type it points at (weapon: link Item).`,
  args: { channel: "string", type: "string", fields: "string" },
  permissions: ["read:objects", "write:objects"], channelType: "objects",
  async run(context, args) {
    const channel = await findChannel(context, String(args.channel), "objects");
    const api = context.write("objects");
    let catalog = await catalogOf(context, channel.id);
    const name = String(args.type).trim();
    if (!catalog.types.some((t) => lower(t.name) === lower(name))) {
      await addType(api, channel.id, name);
      catalog = await catalogOf(context, channel.id);
    }
    const type = typeOf(catalog, name);
    const added: string[] = [];
    for (const line of String(args.fields).split("\n").map((l) => l.trim()).filter(Boolean)) {
      const match = /^([^:]+):\s*([a-z]+)\s*(.*)$/i.exec(line);
      if (!match || !(fieldKinds as readonly string[]).includes(match[2].toLowerCase())) throw new Error(`'${line}' is not "name: kind".`);
      const kind = match[2].toLowerCase() as FieldKind;
      const rest = match[3].trim();
      const config = kind === "choice" ? { options: rest.split("|").map((o) => o.trim()).filter(Boolean) }
        : isLinkKind(kind) && rest ? { target: typeOf(catalog, rest).id } : {};
      await addField(api, type.id, match[1].trim(), kind, config);
      added.push(`${match[1].trim()} (${kind})`);
    }
    return `${type.name} in #${channel.name}${added.length ? ` has new fields: ${added.join(", ")}` : " is ready"}.`;
  },
}, {
  name: "objects_add",
  description: `Adds an object of a type to an objects channel. values has one "field = value" per line (may be empty); link fields take names or keys separated by commas.`,
  args: { channel: "string", type: "string", name: "string", values: "string" },
  permissions: ["read:objects", "write:objects"], channelType: "objects",
  async run(context, args) {
    const channel = await findChannel(context, String(args.channel), "objects");
    const catalog = await catalogOf(context, channel.id);
    const type = typeOf(catalog, String(args.type));
    const planned = planValues(catalog, type.id, `${type.name} '${args.name}'`, String(args.values ?? ""));
    const made = await addObject(context.write("objects"), type.id, String(args.name));
    let done: string[];
    try {
      done = await writeValues(context, made.id, planned);
    } catch (e) {
      await deleteObjects(context.write("objects"), [made.id]).catch(() => {});
      throw e;
    }
    return `Added ${type.name} '${args.name}' (key ${made.key})${done.length ? ` with ${done.join(", ")}` : ""}.`;
  },
}, {
  name: "objects_set",
  description: `Changes field values of an object (by name or key) in an objects channel. values has one "field = value" per line; an empty value goes back to the field's default; link fields take names or keys separated by commas.`,
  args: { channel: "string", object: "string", values: "string" },
  permissions: ["read:objects", "write:objects"], channelType: "objects",
  async run(context, args) {
    const channel = await findChannel(context, String(args.channel), "objects");
    const catalog = await catalogOf(context, channel.id);
    const object = objectOf(catalog, String(args.object));
    claimOrBusy(context, channel.id, `object:${object.id}`, `The object '${object.name}'`);
    const done = await writeValues(context, object.id, planValues(catalog, object.typeId, object.name, String(args.values)));
    return done.length ? `Set ${done.join(", ")} on ${object.name}.` : "There was nothing to set.";
  },
}];

const maxObjectText = 2000;

export const objectsIndex: AgentIndexer = {
  permissions: ["read:objects"], noun: "objects",
  async items(context, channels) {
    const objects = await rowsOfChannels(context, "objects", tables.objects, channels);
    const types = new Map((await context.read("objects", tables.types)).map((t) => [Number(t.id), String(t.name)]));
    const fields = new Map((await context.read("objects", tables.fields)).map((f) => [Number(f.id), String(f.name)]));
    const texts = new Map<number, string[]>();
    for (const v of await context.read("objects", tables.values)) {
      const list = texts.get(Number(v.object_id)) ?? [];
      list.push(decodeEmoji(`${fields.get(Number(v.field_id)) ?? ""}: ${String(v.value ?? "")}`));
      texts.set(Number(v.object_id), list);
    }
    return objects.map((o) => ({
      channelId: Number(o.channel_id), id: Number(o.id), label: decodeEmoji(`${types.get(Number(o.type_id)) ?? ""} ${String(o.name)}`.trim()),
      text: (texts.get(Number(o.id)) ?? []).join("; ").slice(0, maxObjectText),
    }));
  },
};
