// Per-user sidebar state, kept on this device: starred and muted channels, collapsed categories, unread markers and
// unread mention counts. New chat messages mark them (chat/mentions.ts `watchMessages`), opening a channel clears them.
// Unread and mentions are found again at the start from how far each chat was read (core/readPlaces.ts).
import { batch, createSignal } from "solid-js";
import { noteAllRead } from "./readPlaces";
import { readJson, writeJson } from "./storage";

type PerServer = Record<string, number[]>;

const starredKey = "mw.sidebar.starred";
const mutedKey = "mw.sidebar.muted";
const collapsedKey = "mw.sidebar.collapsed";
const homeKey = "mw.newtab.channels";

const [starred, setStarred] = createSignal<PerServer>(readJson(starredKey, {}));
const [muted, setMuted] = createSignal<PerServer>(readJson(mutedKey, {}));
const [collapsed, setCollapsed] = createSignal<PerServer>(readJson(collapsedKey, {}));
// Channels pinned to or hidden from the new tab.
const [home, setHome] = createSignal<{ pinned: PerServer; hidden: PerServer }>(readJson(homeKey, { pinned: {}, hidden: {} }));
const [unread, setUnread] = createSignal<PerServer>({});
// Unread mentions of the signed-in user, per workspace and channel.
const [mentions, setMentions] = createSignal<Record<string, Record<number, number>>>({});

export function starredIds(workspaceId: string): number[] {
  return starred()[workspaceId] ?? [];
}

export function isStarred(workspaceId: string, channelId: number): boolean {
  return starredIds(workspaceId).includes(channelId);
}

export function toggleStar(workspaceId: string, channelId: number): void {
  setStarred((all) => ({ ...all, [workspaceId]: toggle(all[workspaceId] ?? [], channelId) }));
  writeJson(starredKey, starred());
}

// A muted channel plays no sounds, shows no notifications and doesn't light up; mentions of you still count on it.
export const mutedChannels = muted;

export function isMutedChannel(workspaceId: string, channelId: number): boolean {
  return (muted()[workspaceId] ?? []).includes(channelId);
}

export function setMutedChannels(all: PerServer): void {
  setMuted(all);
  writeJson(mutedKey, all);
}

export function toggleMuted(workspaceId: string, channelId: number): void {
  setMutedChannels({ ...muted(), [workspaceId]: toggle(muted()[workspaceId] ?? [], channelId) });
  if (isMutedChannel(workspaceId, channelId) && !mentionCount(workspaceId, channelId)) markRead(workspaceId, channelId);
}

export function homeChoice(workspaceId: string, channelId: number): "pinned" | "hidden" | null {
  const { pinned, hidden } = home();
  return pinned[workspaceId]?.includes(channelId) ? "pinned" : hidden[workspaceId]?.includes(channelId) ? "hidden" : null;
}

// Pinning a hidden channel unhides it, and the other way round; choosing the current one clears it.
export function setHomeChoice(workspaceId: string, channelId: number, choice: "pinned" | "hidden"): void {
  const current = homeChoice(workspaceId, channelId);
  setHome((all) => {
    const without = (list: PerServer) => ({ ...list, [workspaceId]: (list[workspaceId] ?? []).filter((id) => id !== channelId) });
    const next = { pinned: without(all.pinned), hidden: without(all.hidden) };
    if (current !== choice) next[choice][workspaceId].push(channelId);
    return next;
  });
  writeJson(homeKey, home());
}

export function isCollapsed(workspaceId: string, categoryId: number): boolean {
  return (collapsed()[workspaceId] ?? []).includes(categoryId);
}

export function toggleCollapsed(workspaceId: string, categoryId: number): void {
  setCollapsed((all) => ({ ...all, [workspaceId]: toggle(all[workspaceId] ?? [], categoryId) }));
  writeJson(collapsedKey, collapsed());
}

export function isUnread(workspaceId: string, channelId: number): boolean {
  return (unread()[workspaceId] ?? []).includes(channelId);
}

export function hasUnread(workspaceId: string): boolean {
  return (unread()[workspaceId] ?? []).length > 0;
}

export function markUnread(workspaceId: string, channelId: number, mentioned: boolean): void {
  if (!isUnread(workspaceId, channelId)) setUnread((all) => ({ ...all, [workspaceId]: [...(all[workspaceId] ?? []), channelId] }));
  if (mentioned) setMentions((all) => ({ ...all, [workspaceId]: { ...all[workspaceId], [channelId]: mentionCount(workspaceId, channelId) + 1 } }));
}

export function mentionCount(workspaceId: string, channelId: number): number {
  return mentions()[workspaceId]?.[channelId] ?? 0;
}

export function serverMentions(workspaceId: string): number {
  return Object.values(mentions()[workspaceId] ?? {}).reduce((sum, n) => sum + n, 0);
}

export function totalMentions(): number {
  return Object.keys(mentions()).reduce((sum, id) => sum + serverMentions(id), 0);
}

export function markRead(workspaceId: string, channelId: number): void {
  noteAllRead(workspaceId, channelId);
  clearUnread(workspaceId, channelId);
}

// Puts out the channel's marks only: its view notes how far it was read, after finding where the new messages start.
export function clearUnread(workspaceId: string, channelId: number): void {
  if (isUnread(workspaceId, channelId)) setUnread((all) => ({ ...all, [workspaceId]: (all[workspaceId] ?? []).filter((id) => id !== channelId) }));
  if (mentionCount(workspaceId, channelId)) {
    setMentions((all) => {
      const { [channelId]: _cleared, ...rest } = all[workspaceId] ?? {};
      return { ...all, [workspaceId]: rest };
    });
  }
}

// Every channel of the workspace, or only these.
export function markAllRead(workspaceId: string, channelIds?: readonly number[]): void {
  const mentioned = Object.keys(mentions()[workspaceId] ?? {}).map(Number);
  batch(() => {
    for (const id of new Set([...(unread()[workspaceId] ?? []), ...mentioned]))
      if (!channelIds || channelIds.includes(id)) markRead(workspaceId, id);
  });
}

function toggle(list: number[], id: number): number[] {
  return list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
}
