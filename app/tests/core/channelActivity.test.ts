import { describe, expect, it } from "vitest";
import { activityFromLog, recentMs } from "../../src/core/channelActivity";

const now = 1_000_000_000_000;
const commit = (time: number, ops: object[]) => ({ commit: { time, ops }, rejected: null }) as never;

describe("channel activity", () => {
  it("finds recent changes by their own channel or their parent's", async () => {
    const log = [
      commit(now - recentMs - 1, [{ ext: "chat", table: "chat_messages", kind: "insert", id: 1, values: { channel_id: 5 } }]),
      commit(now - 10, [{ ext: "tasks", table: "tasks_comments", kind: "insert", id: 2, values: { task_id: 7 } }]),
      commit(now - 5, [{ ext: "docs", table: "docs_pages", kind: "update", id: 3, values: { body: "x" } }]),
      commit(now - 1, [{ ext: "channels", table: "channels_channels", kind: "insert", id: 9, values: { name: "new" } }]),
    ];
    const rows: Record<string, object[]> = { "tasks/tasks_tasks": [{ id: 7, channel_id: 6 }], "docs/docs_pages": [{ id: 3, channel_id: 8 }] };
    const times = await activityFromLog(log, async (ext, table) => (rows[`${ext}/${table}`] ?? []) as never, now);
    expect([...times]).toEqual([[6, now - 10], [8, now - 5]]);
  });
});
