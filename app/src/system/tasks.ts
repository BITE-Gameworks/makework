// A task board per tasks channel with its own columns and tags, comments and reactions on tasks, issues, dependencies
// and a task history. The rows of tags, assignees, comments, reactions, dependencies and history belong to a task (the
// policy finds their channel through it).
// A packaged built-in (system/packaged.ts): served like a declared plugin, its logic is the plugin's
// (plugins/builtin/tasks/data.ts). These tables are fixed: new columns go into the plugin's manifest.json.
import type { MockPlugin } from "./backend";
import { declaredPlugin, type DeclaredTable } from "./declared";
import { appVersion } from "../core/version";

const tables: DeclaredTable[] = [
      { name: "tasks_columns", parent: null, channel: true, columns: { channel_id: "bigint", name: "text", position: "int", is_done: "bool", keep_done: "int", deleted: "bool" } },
      {
        name: "tasks_tasks", parent: null, channel: true, authored: "author_id",
        columns: {
          channel_id: "bigint", column_id: "bigint", title: "text", notes: "text", position: "int", assignee_id: "bigint",
          author_id: "bigint", created_at: "timestamp", done_at: "timestamp", archived_at: "timestamp", deleted: "bool",
          kind: "text", severity: "text", status: "text", updated_at: "timestamp", steps: "text",
        },
      },
      { name: "tasks_tags", parent: null, channel: true, columns: { channel_id: "bigint", name: "text", color: "text", deleted: "bool" } },
      { name: "tasks_task_tags", parent: "tasks_tasks", columns: { task_id: "bigint", tag_id: "bigint" } },
      { name: "tasks_assignees", parent: "tasks_tasks", columns: { task_id: "bigint", user_id: "bigint" } },
      { name: "tasks_comments", parent: "tasks_tasks", authored: "author_id", columns: { task_id: "bigint", author_id: "bigint", body: "text", created_at: "timestamp", edited_at: "timestamp", deleted: "bool" } },
      { name: "tasks_reactions", parent: "tasks_tasks", authored: "user_id", columns: { task_id: "bigint", user_id: "bigint", code: "text" } },
      { name: "tasks_dependencies", parent: "tasks_tasks", columns: { task_id: "bigint", depends_on_id: "bigint" } },
      {
        name: "tasks_history", parent: "tasks_tasks", authored: "actor_id",
        columns: { task_id: "bigint", actor_id: "bigint", field: "text", from_value: "text", to_value: "text", created_at: "timestamp" },
      },
];

export const tasks: MockPlugin = declaredPlugin({
  name: "tasks",
  version: appVersion,
  description: "Task boards with custom columns, tags, comments and reactions, plus issues, dependencies and a task history.",
  tables,
});
