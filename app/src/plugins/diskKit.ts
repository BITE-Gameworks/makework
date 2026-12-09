// Helpers for plugins' readable-folder layouts (DiskLayout), apart from the folder sync's state (p2p/diskView.ts),
// so plugin packages can use them.
import type { JsonRow } from "../system/data";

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
