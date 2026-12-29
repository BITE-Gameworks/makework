// Getting a coding agent working in the console: whether a Coding agent bot serves the workspace on this computer,
// permissions agents asked for, and fixing either. Members who manage bots fix it themselves; others ask them in chat.
import { createSignal } from "solid-js";
import { createStore } from "solid-js/store";
import { botConfig } from "../core/botConfig";
import { isFree, moveBot } from "../core/botHosting";
import { mayRunHere } from "../core/botHosts";
import { grantedPermissions } from "../core/botCommands";
import { needsAnswer } from "../core/attention";
import { member, memberList, myId } from "../core/members";
import { can, standingOf } from "../core/roles";
import { workspaceApi } from "../core/workspaces";
import { botTypeFor } from "../plugins/registry";

type Row = Readonly<Record<string, unknown>>;

export interface PermissionRequest {
  botUserId: number;
  botName: string;
  permission: string;
  reason: string;
}

const [requests, setRequests] = createStore<Record<string, PermissionRequest[]>>({});
export const permissionRequests = (workspaceId: string) => requests[workspaceId] ?? [];

export function requestPermission(workspaceId: string, request: PermissionRequest) {
  const rest = permissionRequests(workspaceId).filter((r) => r.botUserId !== request.botUserId || r.permission !== request.permission);
  const isNew = rest.length === permissionRequests(workspaceId).length;
  setRequests(workspaceId, [...rest, request]);
  if (!isNew) return;
  needsAnswer({
    tag: `permission:${workspaceId}:${request.botUserId}:${request.permission}`,
    title: `${request.botName} asks for a permission`, body: `${request.permission}${request.reason ? `: ${request.reason}` : ""}`,
  });
}

// Permissions given since the agent last heard, by its bot's user id.
const grants = new Map<number, string[]>();
export function takeGrantNews(botUserId: number): string {
  const given = grants.get(botUserId) ?? [];
  grants.delete(botUserId);
  return given.length ? `The member granted ${given.join(", ")}. Refresh the tool list.` : "";
}

export function dropRequest(workspaceId: string, request: PermissionRequest) {
  setRequests(workspaceId, permissionRequests(workspaceId).filter((r) => r !== request));
}

// Coders served on this computer, by workspace, as agents/connector.ts reports them.
const [served, setServed] = createSignal<Record<string, number[]>>({});
export const servedCoders = (workspaceId: string) => served()[workspaceId] ?? [];
export const setServedCoders = (workspaceId: string, ids: number[]) => setServed({ ...served(), [workspaceId]: ids });

export const managesBots = (workspaceId: string) => can(workspaceId, "manage_bots");

const bots = (workspaceId: string) => workspaceApi(workspaceId).plugin("bots");
const coderRows = async (workspaceId: string) => (await bots(workspaceId).read("bots_bots")).filter((row) => row.type === "coder" && !botConfig(row)._temporary);

export type CoderSetup = { kind: "none" | "starting" } | { kind: "off" | "elsewhere" | "free"; row: Row };

// What stops agents here from reaching the workspace when no Coder is served on this computer.
export async function coderSetup(workspaceId: string): Promise<CoderSetup> {
  const rows = await coderRows(workspaceId);
  const me = myId(workspaceId);
  const here = (row: Row) => Number(row.host) === me && mayRunHere(row);
  const usable = (row: Row) => row.enabled !== false && row.status !== "disabled";
  const mine = rows.find((row) => here(row) && usable(row)) ?? rows.find((row) => isFree(row) && usable(row)) ?? rows.find(here) ?? rows[0];
  if (!mine) return { kind: "none" };
  if (mine.enabled === false || mine.status === "disabled") return { kind: "off", row: mine };
  // On and run here: it is served once it has started.
  return here(mine) ? { kind: "starting" } : { kind: isFree(mine) ? "free" : "elsewhere", row: mine };
}

// Turns the Coder on, run by this computer's member.
export async function hostCoderHere(workspaceId: string, row: Row) {
  const me = myId(workspaceId);
  if (me === null) throw new Error("You aren't a member of this workspace.");
  // Someone else may have taken a free one just now.
  const [now] = await bots(workspaceId).read("bots_bots", { id: Number(row.id) });
  if (isFree(row) && now && !isFree(now) && Number(now.host) !== me) throw new Error(`${String(row.nickname)} was just taken by ${member(workspaceId, Number(now.host)).displayName}.`);
  await moveBot(workspaceId, now ?? row, me, null);
  await bots(workspaceId).call("set-status", { id: Number(row.id), status: "enabled" });
}

// A new Coding agent bot run here, with the permissions its type asks for that the member may give.
export async function addCoder(workspaceId: string) {
  const me = myId(workspaceId);
  const type = botTypeFor("coder")?.type;
  if (me === null || !type) throw new Error("Coding agent bots aren't available here.");
  const taken = new Set((await bots(workspaceId).read("bots_bots")).map((row) => Number(row.user_id)));
  let userId = Math.floor(Date.now() * 1000 + Math.random() * 1000);
  while (taken.has(userId)) userId++;
  const nickname = type.randomName?.(userId) ?? "Coder";
  const permissions = (type.permissions ?? []).filter((p) => !p.endsWith(":*"));
  const created = await bots(workspaceId).call<{ nickname: string; bot_number: number }>("create", {
    user_id: userId, type: "coder", nickname, host: me, config: JSON.stringify({ ...type.defaultConfig?.(), _permissions: permissions }),
  });
  await workspaceApi(workspaceId).plugin("members").call("set-bot-profile", { user_id: userId, bot_type: "coder", nickname: created.nickname, bot_number: created.bot_number });
}

export async function grantPermission(workspaceId: string, request: PermissionRequest) {
  const [row] = await bots(workspaceId).read("bots_bots", { user_id: request.botUserId });
  if (!row) throw new Error(`${request.botName} isn't a bot here any more.`);
  const config = botConfig(row);
  const granted = grantedPermissions(config);
  if (!granted.includes(request.permission))
    await bots(workspaceId).call("update", { id: Number(row.id), config: JSON.stringify({ ...config, _permissions: [...granted, request.permission] }) });
  grants.set(request.botUserId, [...(grants.get(request.botUserId) ?? []), request.permission]);
  dropRequest(workspaceId, request);
}

// Asks the members who manage bots, in the first chat channel, mentioning them.
export async function askManagers(workspaceId: string, text: string) {
  const managers = memberList(workspaceId).filter((m) => !m.bot && standingOf(workspaceId, m.id).permissions.has("manage_bots"));
  if (!managers.length) throw new Error("Nobody here manages bots.");
  const channels = await workspaceApi(workspaceId).plugin("channels").read("channels_channels");
  const chat = channels.filter((c) => c.type === "chat").sort((a, b) => Number(a.position ?? 0) - Number(b.position ?? 0))[0];
  if (!chat) throw new Error("There is no chat channel to ask in.");
  await workspaceApi(workspaceId).plugin("chat").call("post-message", {
    channel_id: Number(chat.id), body: `${managers.map((m) => `<@${m.id}>`).join(" ")} ${text}`,
  });
}
