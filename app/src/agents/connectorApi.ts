// The connector's generic tools: the workspace's plugin API, the same functions and tables the app's own screens
// use, so a connected agent can do what a member can where no skill fits. Reading a plugin needs read:<plugin>,
// calling its functions write:<plugin>; every change is the bot's and passes the workspace's rules like a member's.
import type { ApiValue, FunctionInfo, PluginInfo } from "../api/types";
import { decodeEmoji, encodeEmoji } from "../markdown/emoji";
import type { BotContext } from "../plugins/types";

type Json = Record<string, unknown>;
type Values = Record<string, ApiValue>;

export interface ConnectorTool {
  name: string;
  description: string;
  inputSchema: Json;
  readOnly: boolean;
  run(context: BotContext, args: Json): Promise<string>;
}

const defaultLimit = 100;
const maxLimit = 500;
const maxText = 60_000;

const may = (context: BotContext, plugin: string) => ({ read: context.granted(`read:${plugin}`), write: context.granted(`write:${plugin}`) });

async function usable(context: BotContext): Promise<PluginInfo[]> {
  return (await context.describe()).filter((p) => {
    const can = may(context, p.name);
    return can.read || can.write;
  });
}

async function pluginInfo(context: BotContext, name: unknown): Promise<PluginInfo> {
  const plugin = String(name ?? "").trim();
  const found = (await context.describe()).find((p) => p.name === plugin);
  if (!found) throw new Error(`This workspace has no plugin '${plugin}'. Check the name with api_plugins.`);
  const can = may(context, plugin);
  if (!can.read && !can.write) throw new Error(`This workspace has the plugin '${plugin}', but this bot lacks both read:${plugin} and write:${plugin}.`);
  return found;
}

const functionLine = (fn: FunctionInfo) => {
  const args = fn.args.map((a) => `${a.name}${a.required ? "" : "?"}: ${a.jsonType}`).join(", ");
  const notes = fn.args.filter((a) => a.description).map((a) => `\n    ${a.name}: ${a.description}`).join("");
  return `- ${fn.name}(${args}): ${fn.description}${notes}`;
};

// Text the members wrote is stored with emoji as shortcodes; agents read and write it as plain emoji.
const decodeValues = (value: unknown): unknown =>
  typeof value === "string" ? decodeEmoji(value)
    : Array.isArray(value) ? value.map(decodeValues)
      : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, decodeValues(v)])) : value;
const encodeArgs = (args: Json): Json =>
  Object.fromEntries(Object.entries(args).map(([k, v]) => [k, typeof v === "string" ? encodeEmoji(v) : v]));

const object = (value: unknown, what: string): Values => {
  if (value && typeof value === "object" && !Array.isArray(value)) return encodeArgs(value as Json) as Values;
  throw new Error(`'${what}' must be an object of column values.`);
};

// Never every row of a table by leaving `where` out.
const condition = (value: unknown): Values => {
  const where = object(value, "where");
  if (Object.keys(where).length === 0) throw new Error("'where' needs at least one column, such as { \"id\": 12 }.");
  return where;
};

// The data functions take their table, values and where as parts of the request, not as arguments.
async function callFunction(context: BotContext, plugin: string, name: string, given: Json): Promise<unknown> {
  const client = context.write(plugin);
  const table = String(given.table ?? "");
  if (name === "read") return { rows: await client.read(table, condition(given.where)) };
  if (name === "insert") return { id: await client.insert(table, object(given.values, "values")) };
  if (name === "update") return { updated: await client.update(table, object(given.values, "values"), condition(given.where)) };
  if (name === "delete") return { deleted: await client.delete(table, condition(given.where)) };
  return client.call<unknown>(name, encodeArgs(given) as never);
}

const clipped = (text: string) => (text.length > maxText ? `${text.slice(0, maxText)}\n[cut: ${text.length - maxText} more characters]` : text);

export const connectorApiTools: ConnectorTool[] = [{
  name: "api_plugins",
  description: "Lists the workspace's plugins this bot may use, with what each holds and whether the bot may read it (tables) or change it (functions). Use with api_describe and api_call when no specific tool fits.",
  inputSchema: { type: "object", properties: {} },
  readOnly: true,
  async run(context) {
    const plugins = await usable(context);
    if (!plugins.length) return "This bot may use no plugins. Members who manage bots can give it permissions in Workspace settings > Bots.";
    return plugins.map((p) => {
      const can = may(context, p.name);
      return `- ${p.name} (${[can.read && "read", can.write && "change"].filter(Boolean).join(", ")}): ${p.description}`;
    }).join("\n");
  },
}, {
  name: "api_describe",
  description: "A plugin's functions (what they do and their arguments) and its tables (columns), to find how to do something the specific tools don't cover, like setting an issue's status or commenting on a task.",
  inputSchema: { type: "object", properties: { plugin: { type: "string", description: "The plugin's name, from api_plugins." } }, required: ["plugin"] },
  readOnly: true,
  async run(context, args) {
    const plugin = await pluginInfo(context, args.plugin);
    const can = may(context, plugin.name);
    const functions = plugin.functions.length
      ? `Functions (api_call; ${can.write ? "allowed" : `needs write:${plugin.name}, which this bot lacks`}):\n${plugin.functions.map(functionLine).join("\n")}`
      : "No functions.";
    const tables = plugin.tables.length
      ? `Tables (api_read; ${can.read ? "allowed" : `needs read:${plugin.name}, which this bot lacks`}):\n${plugin.tables.map((t) =>
        `- ${t.name}${t.parent ? ` (rows of ${t.parent})` : ""}: ${t.columns.map((c) => `${c.name} ${c.jsonType}`).join(", ")}`).join("\n")}`
      : "No tables.";
    return clipped(`${plugin.name}: ${plugin.description}\n\n${functions}\n\n${tables}`);
  },
}, {
  name: "api_read",
  description: "Reads rows of a plugin's table, optionally only those whose columns equal the given values. Rows of channels the bot can't see are left out.",
  inputSchema: {
    type: "object",
    properties: {
      plugin: { type: "string" },
      table: { type: "string" },
      where: { type: "object", description: "Column values the rows must have, like {\"channel_id\": 12}.", additionalProperties: true },
      limit: { type: "number", description: `Most rows to return (default ${defaultLimit}, at most ${maxLimit}).` },
      offset: { type: "number", description: "Rows to skip, for the next page." },
    },
    required: ["plugin", "table"],
  },
  readOnly: true,
  async run(context, args) {
    const plugin = await pluginInfo(context, args.plugin);
    if (!context.granted(`read:${plugin.name}`)) throw new Error(`Reading ${plugin.name}'s tables needs read:${plugin.name}, which this bot lacks.`);
    const table = String(args.table ?? "");
    if (!plugin.tables.some((t) => t.name === table))
      throw new Error(`${plugin.name} has no table '${table}'. Its tables: ${plugin.tables.map((t) => t.name).join(", ")}.`);
    const where = args.where && typeof args.where === "object" ? args.where as Record<string, string | number | boolean | null> : undefined;
    const rows = await context.read(plugin.name, table, where);
    const offset = Math.max(0, Math.floor(Number(args.offset) || 0));
    const limit = Math.min(maxLimit, Math.max(1, Math.floor(Number(args.limit) || defaultLimit)));
    const page = rows.slice(offset, offset + limit);
    const more = rows.length > offset + page.length ? `; ${rows.length - offset - page.length} more after these (offset ${offset + page.length})` : "";
    return clipped(`${rows.length} ${rows.length === 1 ? "row" : "rows"}${offset ? `, from ${offset}` : ""}${more}:\n${page.map((r) => JSON.stringify(decodeValues(r))).join("\n")}`);
  },
}, {
  name: "api_call",
  description: "Calls one of a plugin's functions as the bot, the way the app's own screens do; api_describe lists them with their arguments. Changes show as the bot's work.",
  inputSchema: {
    type: "object",
    properties: {
      plugin: { type: "string" },
      function: { type: "string" },
      args: { type: "object", description: "The function's arguments by name.", additionalProperties: true },
    },
    required: ["plugin", "function"],
  },
  readOnly: false,
  async run(context, args) {
    const plugin = await pluginInfo(context, args.plugin);
    const name = String(args.function ?? "");
    if (!plugin.functions.some((f) => f.name === name))
      throw new Error(`${plugin.name} has no function '${name}'. Its functions: ${plugin.functions.map((f) => f.name).join(", ")}.`);
    if (!context.granted(`write:${plugin.name}`)) throw new Error(`Calling ${plugin.name}'s functions needs write:${plugin.name}, which this bot lacks.`);
    const given = args.args && typeof args.args === "object" ? args.args as Json : {};
    const result = await callFunction(context, plugin.name, name, given);
    return clipped(result === undefined ? "Done." : JSON.stringify(decodeValues(result)));
  },
}];
