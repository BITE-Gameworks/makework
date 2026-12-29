// Adding a bot run by this computer's member, with the permissions its type asks for.
import { botTypeFor } from "../plugins/registry";
import { myId } from "./members";
import { workspaceApi } from "./workspaces";

export async function addBot(workspaceId: string, botType: string): Promise<number> {
  const me = myId(workspaceId);
  const type = botTypeFor(botType)?.type;
  if (me === null || !type) throw new Error("Bots of this kind aren't available here.");
  const bots = workspaceApi(workspaceId).plugin("bots");
  const taken = new Set((await bots.read("bots_bots")).map((row) => Number(row.user_id)));
  let userId = Math.floor(Date.now() * 1000 + Math.random() * 1000);
  while (taken.has(userId)) userId++;
  const nickname = type.randomName?.(userId) ?? type.label;
  const permissions = (type.permissions ?? []).filter((p) => !p.endsWith(":*"));
  const created = await bots.call<{ nickname: string; bot_number: number }>("create", {
    user_id: userId, type: botType, nickname, host: me, config: JSON.stringify({ ...type.defaultConfig?.(), _permissions: permissions }),
  });
  await workspaceApi(workspaceId).plugin("members").call("set-bot-profile", { user_id: userId, bot_type: botType, nickname: created.nickname, bot_number: created.bot_number });
  return userId;
}
