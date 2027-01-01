// New chat messages from others on the workspace. Unless you are already looking at that channel, it lights up as
// unread (with a mention count when it names you, core/sidebar.ts). A mention also plays the mention sound and,
// unless you are looking, shows a desktop notification; clicking it opens the message. @everyone and role mentions
// count only while the workspace allows them (core/notifier.ts). A reply in a thread you started plays the
// notification sound and shows a notification when you aren't looking. A muted channel only counts mentions of you.
import { batch } from "solid-js";
import { isBlockedMember } from "../../../dm/friends";
import type { ApiClient } from "../../../api/client";
import { linkUrl, openLink } from "../../../core/links";
import { member, myId } from "../../../core/members";
import { groupMention } from "../../../core/roles";
import { groupMentionsOn, isLooking, notify } from "../../../core/notifier";
import { findChannel, workspaces } from "../../../core/workspaces";
import { noteMentioned } from "../../../core/workspacePriority";
import { noteAllRead, noteNewest, noteRead, readPlace, readPlaces } from "../../../core/readPlaces";
import { isMutedChannel, markUnread } from "../../../core/sidebar";
import { playSound } from "../../../theme/sounds";
import { getMessage, isMemberEvent, listNewMessages, snippet, type ChatMessage } from "./data";

// Synced servers insert old messages when they catch up; only recent ones ping, and those since a workspace was put
// to sleep (core/serverless.ts, low memory).
const recentMs = 60_000;
const asleepSince = new Map<string, number>();

export function countMessagesSince(workspaceId: string, time: number): void {
  asleepSince.set(workspaceId, time);
}

// Messages already counted as unread, per workspace: the start's and the events' overlap.
const counted = new Map<string, Set<number>>();

function countOnce(workspaceId: string, id: number): boolean {
  let ids = counted.get(workspaceId);
  if (!ids) counted.set(workspaceId, (ids = new Set()));
  return ids.size !== ids.add(id).size;
}

// Marks what came in since the channel was last read here, quietly: mentions count, nothing sounds.
function markMissed(workspaceId: string, message: ChatMessage, mine: { id: number; username: string }): void {
  const place = readPlace(workspaceId, message.channelId);
  if (place === undefined || message.id <= place || isLooking(workspaceId, message.channelId) || !countOnce(workspaceId, message.id)) return;
  const muted = isMutedChannel(workspaceId, message.channelId);
  const mentioned = muted ? mentions(message.body, mine) : mentionsMember(workspaceId, message.body, message.authorId, mine);
  if (!muted || mentioned) markUnread(workspaceId, message.channelId, mentioned);
}

// What was unread when the app was last closed. Needs the members and roles, to know mentions.
export async function findMissed(workspaceId: string, api: ApiClient): Promise<void> {
  const me = myId(workspaceId);
  const places = readPlaces(workspaceId);
  if (me === null || Object.keys(places).length === 0) return;
  const messages = await listNewMessages(api.plugin("chat"), places);
  for (const m of messages) {
    noteNewest(workspaceId, m.channelId, m.id);
    // Writing there, on any device, means the earlier messages were seen.
    if (m.authorId === me) noteRead(workspaceId, m.channelId, m.id);
  }
  const mine = member(workspaceId, me);
  batch(() => {
    for (const m of messages) if (m.authorId !== me && !isBlockedMember(m.authorId)) markMissed(workspaceId, m, mine);
  });
}

// `ready`: resolves when the workspace isn't catching up, which pings wait for.
export function watchMessages(workspaceId: string, api: ApiClient, ready: () => Promise<void> = () => Promise.resolve()): void {
  const chat = api.plugin("chat");
  chat.onEvent(async (event) => {
    if (event.table !== "chat_messages" || event.change !== "insert") return;
    const me = myId(workspaceId);
    if (me === null) return;
    const from = Math.min(Date.now() - recentMs, asleepSince.get(workspaceId) ?? Infinity);
    await ready();
    const mine = member(workspaceId, me);
    let pinged = false;
    let replied = false;
    for (const id of event.ids) {
      const message = await getMessage(chat, id).catch(() => null);
      if (!message || message.deleted || isMemberEvent(message)) continue;
      noteNewest(workspaceId, message.channelId, id);
      if (message.authorId === me) {
        noteRead(workspaceId, message.channelId, id);
        continue;
      }
      if (isBlockedMember(message.authorId)) continue;
      if (Date.parse(message.createdAt) < from) {
        markMissed(workspaceId, message, mine);
        continue;
      }
      if (!countOnce(workspaceId, id)) continue;
      const mentioned = mentionsMember(workspaceId, message.body, message.authorId, mine);
      const looking = isLooking(workspaceId, message.channelId);
      if (looking) noteAllRead(workspaceId, message.channelId);
      if (isMutedChannel(workspaceId, message.channelId)) {
        // @everyone and role mentions are part of what was muted.
        if (!looking && mentions(message.body, mine)) markUnread(workspaceId, message.channelId, true);
        continue;
      }
      if (!looking) markUnread(workspaceId, message.channelId, mentioned);
      if (mentioned) {
        noteMentioned(workspaceId);
        // One sound for messages that arrive together.
        if (!pinged) playSound("mention");
        pinged = true;
        if (!looking) notifyMention(workspaceId, message);
      } else if (!looking && message.threadId !== null && (await getMessage(chat, message.threadId).catch(() => null))?.authorId === me) {
        if (!replied && !pinged) playSound("notification");
        replied = true;
        notifyReply(workspaceId, message);
      }
    }
  });
}

function notifyMention(workspaceId: string, message: ChatMessage) {
  const author = member(workspaceId, message.authorId);
  const channel = findChannel(workspaceId, message.channelId)?.name ?? "chat";
  const server = workspaces.byId[workspaceId]?.info.name ?? "";
  notify({
    kind: "mention",
    tag: `mention:${workspaceId}:${message.channelId}`,
    title: `${author.displayName} mentioned you`,
    body: `#${channel}${server ? ` · ${server}` : ""}\n${snippet(readableMentions(workspaceId, message.body), 140)}`,
    icon: author.avatar.startsWith("data:image/") ? author.avatar : undefined,
    onClick: () => openLink(linkUrl({ workspaceId, channelId: message.channelId, target: { kind: "message", id: message.id } })),
  });
}

function notifyReply(workspaceId: string, message: ChatMessage) {
  const author = member(workspaceId, message.authorId);
  const channel = findChannel(workspaceId, message.channelId)?.name ?? "chat";
  notify({
    kind: "reply",
    tag: `reply:${workspaceId}:${message.threadId}`,
    title: `${author.displayName} replied to you`,
    body: `#${channel}\n${snippet(readableMentions(workspaceId, message.body), 140)}`,
    icon: author.avatar.startsWith("data:image/") ? author.avatar : undefined,
    onClick: () => openLink(linkUrl({ workspaceId, channelId: message.channelId, target: { kind: "message", id: message.id } })),
  });
}

// Whether the text names this member: <@id>, or @username in text from before mentions by id.
export function mentions(body: string, who: { id: number; username: string }): boolean {
  if (body.includes(`<@${who.id}>`)) return true;
  const escaped = who.username.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
  return new RegExp(String.raw`(^|[^\w@])@${escaped}(?![\w-])`, "i").test(body);
}

// <@id> as @Display Name, for plain text such as notifications.
export function readableMentions(workspaceId: string, body: string): string {
  return body.replace(/<@(\d+)>/g, (_, id: string) => `@${member(workspaceId, Number(id)).displayName}`);
}

export function mentionsMember(workspaceId: string, body: string, authorId: number, mine: { id: number; username: string }) {
  if (mentions(body, mine)) return true;
  const group = groupMention(workspaceId, body, authorId);
  const allowed = groupMentionsOn(workspaceId);
  return (group === "everyone" && allowed.everyone) || (group === "role" && allowed.roles);
}
