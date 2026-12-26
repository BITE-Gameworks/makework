// Helpers for plugins' readable-folder layouts (DiskLayout), apart from the folder sync's state (p2p/diskView.ts),
// so plugin packages can use them.
import type { JsonRow } from "../system/data";
import type { DiskChange } from "./types";

// A bot can save output here without its channel being synced. The mirror places only bytes it finds locally.
export function outputHash(url: unknown): string | null {
  return typeof url === "string" ? /^mwc:([a-f0-9]{64})$/.exec(url)?.[1] ?? null : null;
}

// Rows that aren't deleted and whose parents (by `parent_id`, rows of the same list) aren't either. Big trees are
// walked once: each row's answer is kept.
export function livingRows(rows: JsonRow[]): JsonRow[] {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const living = new Map<number, boolean>();
  const alive = (row: JsonRow): boolean => {
    let result = living.get(row.id);
    if (result === undefined) {
      living.set(row.id, false);
      const parent = row.parent_id == null ? undefined : byId.get(Number(row.parent_id));
      result = row.deleted !== true && (row.parent_id == null || (!!parent && alive(parent)));
      living.set(row.id, result);
    }
    return result;
  };
  return rows.filter(alive);
}

// The folder path of a row in a tree, by `parent_id`: each parent's name from `nameOf`, unique in its folder.
export function treePaths(rows: JsonRow[], name: (folder: string[], key: string, wanted: string) => string,
  nameOf: (row: JsonRow) => string, root: string[] = []): Map<number, string[]> {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const paths = new Map<number, string[]>();
  const pathOf = (row: JsonRow): string[] => {
    let result = paths.get(row.id);
    if (!result) {
      const parent = row.parent_id == null ? undefined : byId.get(Number(row.parent_id));
      const folder = parent ? pathOf(parent) : root;
      result = [...folder, name(folder, `row:${row.id}`, nameOf(row))];
      paths.set(row.id, result);
    }
    return result;
  };
  for (const row of rows) pathOf(row);
  return paths;
}

// "text:" records hash a file's text with SHA-256 (electron/mirror.js), as hex.
export async function sha256Text(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Whether a changed file was changed from what the app would write now, so the difference is what was done on disk.
export const changedOnlyOnDisk = async (change: DiskChange, current: string): Promise<boolean> =>
  !change.base || change.base === `text:${await sha256Text(current)}`;

export const changedInBoth = "It was changed in the app too, so this version wasn't taken in. Copy what you need from it, then "
  + "delete it: the app writes the current one again.";

// JSON with sorted keys, so the same value compares equal whatever order its keys were written in.
export const stableJson = (value: unknown): string => JSON.stringify(value, (_key, v: unknown) =>
  v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v);
