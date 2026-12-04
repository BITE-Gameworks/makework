// What the channel types' overviews (ClientPlugin.overview) are made with.
import type { Row } from "../api/types";
import type { OverviewMember, OverviewStat } from "./types";

// { value: 1, label: "open task" }, { value: 2, label: "open tasks" }
export const counted = (value: number, noun: string): OverviewStat => ({ value, label: value === 1 ? noun : `${noun}s` });

export const live = (rows: Row[]) => rows.filter((row) => row.deleted !== true);

// Newest first by a time column; ids are time-ordered, so they decide between equal times.
export const newest = (rows: Row[], column = "created_at") =>
  [...rows].sort((a, b) => (Date.parse(String(b[column])) || 0) - (Date.parse(String(a[column])) || 0) || b.id - a.id);

// One entry per member, from the ids of who did each thing.
export function tally(userIds: Iterable<unknown>): OverviewMember[] {
  const counts = new Map<number, number>();
  for (const id of userIds) if (id) counts.set(Number(id), (counts.get(Number(id)) ?? 0) + 1);
  return [...counts].map(([userId, count]) => ({ userId, count }));
}

// Who made each row, and who changed it last when that was someone else.
export const writers = (rows: Row[]) => rows.flatMap((row) => (row.updated_by && row.updated_by !== row.author_id ? [row.author_id, row.updated_by] : [row.author_id]));
