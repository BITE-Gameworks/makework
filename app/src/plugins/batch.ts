// Several changes to a declared plugin's tables sent as one commit (its `batch`).
import { ApiRequestError, type PluginClient } from "../api/client";
import type { ApiValue } from "../api/types";
import type { BatchOp } from "../system/declared";

type Row = Record<string, ApiValue>;

// The changes one action makes, sent as one commit (the declared plugin's `batch`), so the action happens whole or not
// at all and members see it as one change. Apps from before `batch` (a plugin's package, installed there) make
// them one at a time.
type Ref = { $id: number };
const batchMissing = new WeakSet<PluginClient>();

export class Changes {
  private readonly ops: BatchOp[] = [];

  insert(table: string, values: Record<string, ApiValue | Ref>): Ref {
    this.ops.push({ kind: "insert", table, values });
    return { $id: this.ops.length - 1 };
  }

  update(table: string, values: Row, where: Row): void {
    this.ops.push({ kind: "update", table, values, where });
  }

  delete(table: string, where: Row): void {
    this.ops.push({ kind: "delete", table, where });
  }

  // The ids the inserts got, in order of the changes (null for the others).
  async send(api: PluginClient): Promise<(number | null)[]> {
    if (this.ops.length === 0) return [];
    if (!batchMissing.has(api)) {
      try {
        return (await api.call<{ ids: (number | null)[] }>("batch", { ops: JSON.stringify(this.ops) })).ids;
      } catch (e) {
        if (!(e instanceof ApiRequestError) || e.code !== "no_handler") throw e;
        batchMissing.add(api);
      }
    }
    const ids: (number | null)[] = [];
    const resolved = (values: Record<string, unknown> = {}) => Object.fromEntries(Object.entries(values).map(([key, value]) =>
      [key, value && typeof value === "object" ? ids[(value as Ref).$id] : value])) as Row;
    for (const op of this.ops) {
      if (op.kind === "insert") ids.push(await api.insert(op.table, resolved(op.values)));
      else {
        if (op.kind === "update") await api.update(op.table, resolved(op.values), resolved(op.where));
        else await api.delete(op.table, resolved(op.where));
        ids.push(null);
      }
    }
    return ids;
  }
}

