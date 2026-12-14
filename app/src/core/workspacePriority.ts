// How often a workspace closed to save memory is checked (core/serverless.ts, low memory). Automatic follows how often
// the member opens it on this device; a level they set themselves counts on all their devices (core/syncedPrefs.ts).
import { createSignal } from "solid-js";
import { account } from "./account";
import { readJson, writeJson } from "./storage";

export const priorities = ["high", "normal", "low"] as const;
export type Priority = (typeof priorities)[number];

const minute = 60_000;
const day = 24 * 60 * minute;
const checkEvery: Record<Priority, number> = { high: 15 * minute, normal: 45 * minute, low: 150 * minute };
// Where the member was mentioned lately, they shouldn't hear of an answer hours later.
const mentionedMs = 3 * day;
const mentionedEvery = 60 * minute;

// Each day with an opening adds one, fading over a week: opened on most days it stays above `oftenScore`.
const fadeMs = 7 * day;
const oftenScore = 3;
const rarelyMs = 14 * day;

export interface Use {
  score: number;
  // When `score` was last added to.
  countedAt: number;
  openedAt: number;
  mentionedAt?: number;
}

const scoreAt = (use: Use, now: number) => use.score * Math.exp(-Math.max(0, now - use.countedAt) / fadeMs);
const sameDay = (a: number, b: number) => new Date(a).toDateString() === new Date(b).toDateString();

// A workspace first seen now counts as opened now, so it starts at normal.
export const newUse = (now: number): Use => ({ score: 0, countedAt: 0, openedAt: now });

export function withOpening(use: Use, now: number): Use {
  if (use.score > 0 && sameDay(use.countedAt, now)) return { ...use, openedAt: now };
  return { ...use, score: scoreAt(use, now) + 1, countedAt: now, openedAt: now };
}

export function priorityOf(use: Use, now: number): Priority {
  if (now - use.openedAt >= rarelyMs) return "low";
  return scoreAt(use, now) >= oftenScore ? "high" : "normal";
}

export function checkInterval(priority: Priority, use: Use, now: number): number {
  const mentioned = use.mentionedAt !== undefined && now - use.mentionedAt < mentionedMs;
  return mentioned ? Math.min(checkEvery[priority], mentionedEvery) : checkEvery[priority];
}

const useKey = "mw.workspaceUse";
const [uses, setUses] = createSignal<Record<string, Use>>(readJson(useKey, {}));

function saveUse(workspaceId: string, use: Use): void {
  setUses((all) => ({ ...all, [workspaceId]: use }));
  writeJson(useKey, uses());
}

const useOf = (workspaceId: string): Use => uses()[workspaceId] ?? newUse(Date.now());

export function noteSeen(workspaceId: string): void {
  if (!uses()[workspaceId]) saveUse(workspaceId, newUse(Date.now()));
}

// Called all the time a workspace is on screen; saved now and then.
export function noteOpened(workspaceId: string): void {
  const use = useOf(workspaceId);
  const now = Date.now();
  if (use.score > 0 && sameDay(use.countedAt, now) && now - use.openedAt < 5 * minute) return;
  saveUse(workspaceId, withOpening(use, now));
}

export function noteMentioned(workspaceId: string): void {
  saveUse(workspaceId, { ...useOf(workspaceId), mentionedAt: Date.now() });
}

export const automaticPriority = (workspaceId: string): Priority => priorityOf(useOf(workspaceId), Date.now());
export const workspacePriority = (workspaceId: string): Priority => chosenPriority(workspaceId) ?? automaticPriority(workspaceId);
export const workspaceCheckInterval = (workspaceId: string): number =>
  checkInterval(workspacePriority(workspaceId), useOf(workspaceId), Date.now());

type Chosen = Record<string, Priority>;
const [chosen, setChosen] = createSignal<Chosen>({});
const chosenKey = (accountId: string) => `mw.workspacePriority.${accountId}`;
let loadedFor: string | null | undefined;

function loadedAccount(): string | null {
  const id = account()?.id ?? null;
  if (loadedFor !== id) {
    loadedFor = id;
    setChosen(id === null ? {} : cleaned(readJson<unknown>(chosenKey(id), {})));
  }
  return id;
}

function cleaned(value: unknown): Chosen {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, Priority] => priorities.includes(entry[1] as Priority)));
}

// Every level the member set, for the account's synced preferences.
export function chosenPriorities(): Chosen {
  loadedAccount();
  return chosen();
}

export function setChosenPriorities(value: unknown): void {
  const id = loadedAccount();
  if (id === null) return;
  setChosen(cleaned(value));
  writeJson(chosenKey(id), chosen());
}

export const chosenPriority = (workspaceId: string): Priority | undefined => chosenPriorities()[workspaceId];

// Null goes back to automatic.
export function choosePriority(workspaceId: string, priority: Priority | null): void {
  const { [workspaceId]: _previous, ...rest } = chosenPriorities();
  setChosenPriorities(priority ? { ...rest, [workspaceId]: priority } : rest);
}

export function intervalText(ms: number): string {
  const minutes = Math.round(ms / minute);
  if (minutes < 60) return `${minutes} minutes`;
  const hours = minutes / 60;
  return hours === 1 ? "hour" : `${hours} hours`;
}
