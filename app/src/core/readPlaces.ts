// How far each chat was read on this device: the id of the newest message seen there (messages are listed by id). It
// marks where new messages start, and what came in while the app was closed.
import { readJson, writeJson } from "./storage";

type Places = Record<string, Record<number, number>>;

const key = "mw.readPlaces";
const writeDelay = 1000;

const places: Places = readJson(key, {});
// The newest message known in each channel, read or not.
const newest: Places = {};
let timer: ReturnType<typeof setTimeout> | undefined;

function raise(all: Places, workspaceId: string, channelId: number, messageId: number): boolean {
  const own = (all[workspaceId] ??= {});
  if ((own[channelId] ?? 0) >= messageId) return false;
  own[channelId] = messageId;
  return true;
}

// Other windows keep places too: the furthest wins.
function write(): void {
  clearTimeout(timer);
  timer = undefined;
  for (const [workspaceId, channels] of Object.entries(readJson<Places>(key, {})))
    for (const [channelId, id] of Object.entries(channels)) raise(places, workspaceId, Number(channelId), id);
  writeJson(key, places);
}

export const readPlaces = (workspaceId: string): Readonly<Record<number, number>> => places[workspaceId] ?? {};

// Undefined for a channel never opened here.
export const readPlace = (workspaceId: string, channelId: number): number | undefined => places[workspaceId]?.[channelId];

export function noteNewest(workspaceId: string, channelId: number, messageId: number): void {
  raise(newest, workspaceId, channelId, messageId);
}

// Reading only moves on, never back.
export function noteRead(workspaceId: string, channelId: number, messageId: number): void {
  noteNewest(workspaceId, channelId, messageId);
  if (raise(places, workspaceId, channelId, messageId)) timer ??= setTimeout(write, writeDelay);
}

export function noteAllRead(workspaceId: string, channelId: number): void {
  const id = newest[workspaceId]?.[channelId];
  if (id !== undefined) noteRead(workspaceId, channelId, id);
}

if (typeof window !== "undefined" && typeof window.addEventListener === "function")
  window.addEventListener("pagehide", () => timer !== undefined && write());
