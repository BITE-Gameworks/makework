// When each channel last had content changed, from the workspace's signed log. Only the recent part of the log is
// read: older commits carry no ops in memory, and anything older than `recentMs` counts as quiet anyway.
import type { Row } from "../api/types";
import type { Commit } from "../p2p/log";
import { rowParents } from "../p2p/policy";
import { workspaceLedger } from "./serverless";
import { workspaceApi } from "./workspaces";

export const recentMs = 7 * 24 * 60 * 60 * 1000;

type Log = Iterable<{ commit: Pick<Commit, "time" | "ops">; rejected: string | null }>;
type ReadTable = (ext: string, table: string) => Promise<Row[]>;

export async function activityFromLog(log: Log, read: ReadTable, now = Date.now()): Promise<Map<number, number>> {
  const latest = new Map<string, { ext: string; table: string; id: number; time: number; channel: number | null; parent: number | null }>();
  for (const { commit, rejected } of log) {
    const time = Math.min(commit.time, now);
    if (rejected !== null || now - time > recentMs) continue;
    for (const op of commit.ops ?? []) {
      if (op.ext === "channels") continue;
      const key = `${op.ext}/${op.table}/${op.id}`;
      const seen = latest.get(key);
      const channel = typeof op.values?.channel_id === "number" ? op.values.channel_id : seen?.channel ?? null;
      const column = rowParents[`${op.ext}/${op.table}`]?.column;
      const parent = column && typeof op.values?.[column] === "number" ? op.values[column] as number : seen?.parent ?? null;
      latest.set(key, { ext: op.ext, table: op.table, id: op.id, time: Math.max(time, seen?.time ?? 0), channel, parent });
    }
  }

  const tables = new Map<string, Promise<Map<number, Row>>>();
  const rowOf = async (ext: string, table: string, id: number) => {
    const key = `${ext}/${table}`;
    if (!tables.has(key)) tables.set(key, read(ext, table).then((rows) => new Map(rows.map((r) => [Number(r.id), r]))).catch(() => new Map()));
    return (await tables.get(key)!).get(id);
  };
  const channelOf = async (ext: string, table: string, id: number, parentId: number | null): Promise<number | null> => {
    let row = await rowOf(ext, table, id);
    let parent: number | null = parentId;
    for (let depth = 0; depth < 4; depth++) {
      if (typeof row?.channel_id === "number") return row.channel_id;
      const link = rowParents[`${ext}/${table}`];
      if (!link) return null;
      const next = typeof row?.[link.column] === "number" ? row[link.column] as number : parent;
      if (next === null) return null;
      ({ ext, table } = link);
      row = await rowOf(ext, table, next);
      parent = null;
    }
    return null;
  };

  const times = new Map<number, number>();
  for (const entry of latest.values()) {
    const channel = entry.channel ?? await channelOf(entry.ext, entry.table, entry.id, entry.parent);
    if (channel !== null && entry.time > (times.get(channel) ?? 0)) times.set(channel, entry.time);
  }
  return times;
}

// Null when the workspace keeps no log on this device (a server workspace): then nothing is known to be quiet.
export async function channelActivity(workspaceId: string): Promise<Map<number, number> | null> {
  const ledger = workspaceLedger(workspaceId);
  if (!ledger) return null;
  const api = workspaceApi(workspaceId);
  return activityFromLog(ledger.log(), (ext, table) => api.plugin(ext).read(table));
}
