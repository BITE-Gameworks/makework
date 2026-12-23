// How long a deleted row's content is kept (decision 0097).
import { describe, expect, it } from "vitest";
import { contentHold, contentRefs, setsContentUntil } from "../../src/p2p/contentHold";

const now = Date.parse("2026-06-15T12:00:00Z");
const later = "2026-07-01T00:00:00.000Z";
const earlier = "2026-06-01T00:00:00.000Z";

const text = (...names: string[]) => Object.fromEntries(names.map((name) => [name, "text"]));
const tasks = (columns: string[]) => ({
  name: "tasks",
  tables: [
    { name: "tasks_tasks", columns: text("notes", "deleted", ...columns) },
    { name: "tasks_comments", columns: text("task_id", "body", "deleted") },
  ],
});
type Rows = Record<string, ({ id: number } & Record<string, unknown>)[]>;
const holdOf = (manifest: ReturnType<typeof tasks>, table: string, rows: Rows) => contentHold(manifest, table, (name) => rows[name] ?? [], now);

describe("content of a deleted row", () => {
  it("is held until its time, then let go of", () => {
    const hold = holdOf(tasks(["content_until"]), "tasks_tasks", {});
    expect(hold({ id: 1, deleted: false }).state).toBe("live");
    // Restored: a time left from before says nothing.
    expect(hold({ id: 1, deleted: false, content_until: earlier }).state).toBe("live");
    expect(hold({ id: 1, deleted: true, content_until: later })).toEqual({ state: "held", until: Date.parse(later) });
    expect(hold({ id: 1, deleted: true, content_until: earlier })).toEqual({ state: "lapsed", until: null });
    expect(hold({ id: 1, deleted: true, content_until: null }).state).toBe("deleted");
    expect(hold({ id: 1, deleted: true }).state).toBe("deleted");
  });

  it("goes with the row it is a part of", () => {
    const rows = {
      tasks_tasks: [{ id: 1, deleted: false }, { id: 2, deleted: true, content_until: later }, { id: 3, deleted: true, content_until: earlier }, { id: 4, deleted: true }],
    };
    const hold = holdOf(tasks(["content_until"]), "tasks_comments", rows);
    expect([1, 2, 3, 4].map((task) => hold({ id: 9, task_id: task, deleted: false }).state)).toEqual(["live", "held", "lapsed", "deleted"]);
    expect(hold({ id: 9, task_id: 1, deleted: true }).state).toBe("deleted");
  });

  it("stays with a part where its table can't say how long, as before", () => {
    const older = tasks([]);
    expect(setsContentUntil(older, "tasks_tasks")).toBe(false);
    expect(holdOf(older, "tasks_comments", { tasks_tasks: [{ id: 1, deleted: true }] })({ id: 9, task_id: 1, deleted: false }).state).toBe("live");
  });

  it("goes with a deleted folder, however deep, and with one that is gone or in a loop", () => {
    const manifest = { name: "files", tables: [{ name: "files_entries", tree: "parent_id", columns: text("parent_id", "deleted") }] };
    const rows = [
      { id: 1, parent_id: null, deleted: true }, { id: 2, parent_id: 1, deleted: false }, { id: 3, parent_id: 2, deleted: false },
      { id: 4, parent_id: null, deleted: false }, { id: 5, parent_id: 4, deleted: false }, { id: 6, parent_id: 99, deleted: false },
      { id: 7, parent_id: 8, deleted: false }, { id: 8, parent_id: 7, deleted: false },
    ];
    const hold = contentHold(manifest, "files_entries", () => rows, now);
    expect(rows.filter((row) => hold(row).state === "live").map((row) => row.id)).toEqual([4, 5]);
  });

  it("is found in any text of a row", () => {
    const [a, b] = ["a".repeat(64), "b".repeat(64)];
    expect(contentRefs({ id: 1, notes: `see ![x](mwc:${a}) and ![y](mwc:${b})`, steps: null, n: 3, url: `mwc:${a}` })).toEqual([a, b, a]);
  });
});
