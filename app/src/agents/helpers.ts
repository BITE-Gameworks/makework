// Helper bots: bots a bot creates for work (config `_parent`), with the permissions it holds itself. An agent leader's
// helpers and a coding agent's sub agents are both made and powered on here.
import { botCategories, botConfig, botParent } from "../core/botConfig";
import { grantedPermissions } from "../core/botCommands";
import { botTypeFor } from "../plugins/registry";
import type { BotContext } from "../plugins/types";
import { mcpPermissionPrefix } from "./mcp";

type Row = Readonly<Record<string, unknown>>;

export const helperRows = async (context: BotContext): Promise<Row[]> =>
  (await context.api.read("bots_bots")).filter((row) => botParent(row) === context.bot.id);

// What a helper of this type may get: the type's own permissions the parent holds (never `spawn`), and the parent's
// MCP servers.
export function inheritedPermissions(context: BotContext, type: string): string[] {
  const declared = botTypeFor(type)?.type.permissions ?? [];
  return [
    ...declared.filter((p) => p !== "spawn" && context.granted(p)),
    ...grantedPermissions(context.bot.config).filter((p) => p.startsWith(mcpPermissionPrefix) && context.granted(p)),
  ];
}

// The helper named `nickname`, made when there is none.
export async function helperNamed(context: BotContext, type: string, nickname: string, config: Record<string, unknown>): Promise<Row> {
  const find = async () => (await helperRows(context)).find((row) => String(row.nickname) === nickname && String(row.type) === type);
  const found = await find();
  if (found) return found;
  await context.createBot(type, nickname, config);
  const made = await find();
  if (!made) throw new Error(`Couldn't make the helper ${nickname}.`);
  return made;
}

// Names the helper, gives it `config` and the parent's permissions as they are now, and powers it on. Its own keys
// (server, apiKey) are dropped: a helper thinks with what the parent says.
// `host`: the member whose device runs it, when it must be a given one.
export async function readyHelper(context: BotContext, row: Row, nickname: string, config: Record<string, unknown>, host?: number): Promise<number> {
  const userId = Number(row.user_id);
  if (String(row.nickname) !== nickname) await context.renameBot(userId, nickname);
  const before = botConfig(row);
  const next: Record<string, unknown> = { ...before, ...config, _permissions: inheritedPermissions(context, String(row.type)) };
  const limit = botCategories(context.bot.config);
  if (limit.length) next.categories = limit;
  else delete next.categories;
  delete next.server;
  delete next.apiKey;
  if (JSON.stringify(next) !== JSON.stringify(before) || (host !== undefined && Number(row.host) !== host))
    await context.api.call("update", { id: Number(row.id), config: JSON.stringify(next), ...(host !== undefined ? { host } : {}) });
  await context.api.call("set-status", { id: Number(row.id), status: "enabled" });
  return userId;
}

export async function powerOff(context: BotContext, row: Row) {
  await context.api.call("set-status", { id: Number(row.id), status: "disabled" }).catch(() => {});
  await context.api.call("memory-clear", { bot_id: Number(row.id) }).catch(() => {});
}

// A temporary helper goes for good; its member profile stays for history, as for any removed bot.
export async function removeHelper(context: BotContext, userId: number) {
  const row = (await helperRows(context)).find((r) => Number(r.user_id) === userId);
  if (row) await context.api.call("remove", { id: Number(row.id) }).catch(() => {});
}
