import { expect, it, vi } from "vitest";
import type { OverviewContext } from "../../../../src/plugins/types";
import { tasksCore } from "../../../../src/plugins/builtin/tasks/plugin";

vi.mock("../../../../src/plugins/builtin/tasks/TasksView", () => ({ default: () => null }));

it("expands only open assignments with the latest visible comment and issue details", async () => {
  const tables = {
    tasks_tasks: [
      { id: 1, title: "Crash", kind: "issue", notes: "On startup", steps: "Launch", author_id: 9 },
      { id: 2, assignee_id: 7, status: "resolved" },
      { id: 3, assignee_id: 8 },
    ],
    tasks_columns: [],
    tasks_assignees: [{ task_id: 1, user_id: 7 }],
    tasks_comments: [
      { id: 5, task_id: 1, body: "Removed", deleted: true },
      { id: 4, task_id: 1, body: "Reproduced", author_id: 8 },
      { id: 3, task_id: 1, body: "Old" },
    ],
  };
  const context = {
    users: { me: () => 7, get: (id: number) => ({ displayName: "User " + id }) },
    rows: async (table: keyof typeof tables) => tables[table],
  } as unknown as OverviewContext;
  const items = await tasksCore.preview!.tasks.items(context);
  expect(items).toMatchObject([{ target: { kind: "task", id: 1 }, sections: [
    { label: "By User 9", body: "On startup" },
    { label: "Steps to reproduce", body: "Launch" },
    { label: "Latest comment by User 8", body: "Reproduced" },
  ] }]);
});
