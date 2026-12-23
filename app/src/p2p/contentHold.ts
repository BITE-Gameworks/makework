// How long content (mwc: refs) is kept for a row that was deleted, not removed: one rule for the nodes that store it
// (node/host.ts), members' apps (p2p/content.ts) and what the Overview counts (overview/sizes.ts).
//
// A table with a `deleted` column may have a time column `content_until`. Deleting a row sets it to when its content may
// go: until then the content is kept, so the row can be restored whole; from then on it is let go of. A row deleted
// without one (an older app, a table without the column) keeps nothing. Rows that are parts of another row (a task's
// comments) go with it. Decision 0097.
import type { MockManifest } from "../system/data";
import { rowParents } from "./policy";

export const contentUntil = "content_until";

// live: not deleted. held: deleted, its content still kept. lapsed: deleted, its `content_until` has passed.
// deleted: deleted without one.
export interface ContentHold {
  state: "live" | "held" | "lapsed" | "deleted";
  // When a held row's content may go.
  until: number | null;
}

type Row = Record<string, unknown> & { id: number };
type Table = Pick<MockManifest["tables"][number], "name" | "tree"> & { columns: Record<string, unknown> };

const live: ContentHold = { state: "live", until: null };
const deleted: ContentHold = { state: "deleted", until: null };

function ownHold(row: Row, now: number): ContentHold {
  if (row.deleted !== true) return live;
  const until = Date.parse(String(row[contentUntil] ?? ""));
  if (Number.isNaN(until)) return deleted;
  return until > now ? { state: "held", until } : { state: "lapsed", until: null };
}

const hasColumn = (table: Table | undefined, column: string) => !!table && Object.hasOwn(table.columns, column);

export const setsContentUntil = (manifest: { tables: Table[] }, table: string): boolean =>
  hasColumn(manifest.tables.find((t) => t.name === table), contentUntil);

// Refs to stored content in a row's values.
export const contentRefs = (row: Record<string, unknown>): string[] => Object.values(row).flatMap((value) =>
  typeof value === "string" && value.includes("mwc:") ? [...value.matchAll(/mwc:([a-f0-9]{64})/g)].map((m) => m[1]) : []);

// Tells it for the rows of one table. `select` reads a table of the same plugin; what is read once is kept, so make a
// new one for each pass.
export function contentHold(
  manifest: { name: string; tables: Table[] }, name: string, select: (table: string) => Row[], now = Date.now(),
): (row: Row) => ContentHold {
  const table = manifest.tables.find((t) => t.name === name);
  if (table?.tree && hasColumn(table, "deleted")) return treeHold(table.tree, () => select(name));
  const parent = rowParents[`${manifest.name}/${name}`];
  if (!parent || parent.ext !== manifest.name || !setsContentUntil(manifest, parent.table)) return (row) => ownHold(row, now);
  let parents: Map<number, Row> | undefined;
  return (row) => {
    const own = ownHold(row, now);
    if (own.state !== "live") return own;
    parents ??= new Map(select(parent.table).map((r) => [r.id, r]));
    const above = parents.get(Number(row[parent.column]));
    return above ? ownHold(above, now) : own;
  };
}

// A table that is a tree (`tree`, system/data.ts: a files channel's folders): a row under a deleted row is deleted too,
// and so is one whose parent row is gone.
function treeHold(column: string, select: () => Row[]): (row: Row) => ContentHold {
  let byId: Map<number, Row> | undefined;
  const known = new Map<number, boolean>();
  return (row) => {
    byId ??= new Map(select().map((r) => [r.id, r]));
    const path: number[] = [];
    let at: Row | undefined = row;
    let gone = false;
    while (at) {
      const before = known.get(at.id);
      if (before !== undefined) {
        gone = before;
        break;
      }
      // Longer than the table: a loop, which nothing reaches from the root.
      if (at.deleted === true || path.length > byId.size) {
        gone = true;
        break;
      }
      path.push(at.id);
      const parentId: unknown = at[column];
      if (parentId === null || parentId === undefined) break;
      at = typeof parentId === "number" ? byId.get(parentId) : undefined;
      if (!at) gone = true;
    }
    for (const id of path) known.set(id, gone);
    return gone ? deleted : live;
  };
}
