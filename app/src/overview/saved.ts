// What a web remembers on this device, per account and web (a workspace, or a docs channel): where the member put the
// cards, and when they last looked.
import { account } from "../core/account";
import { readJson, removeKey, writeJson } from "../core/storage";
import type { Place } from "./layout";

const keyFor = (what: string, web: string) => `mw.overview.${what}.${account()?.id ?? ""}.${web}`;

export type Places = ReadonlyMap<number, Place>;

export function savedPlaces(web: string): Places | null {
  const saved = readJson<[number, Place][] | null>(keyFor("places", web), null);
  return Array.isArray(saved) ? new Map(saved) : null;
}

export function savePlaces(web: string, places: Places | null): void {
  if (places) writeJson(keyFor("places", web), [...places]);
  else removeKey(keyFor("places", web));
}

// Looking again within this time goes on with the same look: following a highlighted card and coming back keeps the
// others highlighted.
const sameLookMs = 60 * 60_000;
export interface Look { since: number; until: number }

export const nextLook = (last: Look | null, now: number): Look =>
  ({ since: !last ? now : now - last.until > sameLookMs ? last.until : last.since, until: now });

// Counts as looking from now; returns from when changes are new.
export function look(web: string): number {
  const next = nextLook(readJson<Look | null>(keyFor("seen", web), null), Date.now());
  writeJson(keyFor("seen", web), next);
  return next.since;
}
