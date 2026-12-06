import { decodeEmoji } from "../../../markdown/emoji";
import { counted, live, newest, tally } from "../../overviewKit";
import type { OverviewProvider } from "../../types";
import { severityLabel, statusLabel } from "./data";

export const tasksOverview: OverviewProvider = async (context) => {
  const tasks = newest(live(await context.rows("tasks_tasks")));
  const of = { column: "task_id", ids: tasks.map((t) => t.id) };
  const [columns, comments, history] = await Promise.all([
    context.rows("tasks_columns"), context.rows("tasks_comments", of).then(live), context.rows("tasks_history", of),
  ]);
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const columnNames = new Map(columns.map((c) => [c.id, String(c.name)]));
  const isDone = (t: (typeof tasks)[number]) => !!t.done_at || !!t.archived_at || t.status === "resolved";
  const issues = tasks.filter((t) => t.kind === "issue" && !isDone(t));
  const open = tasks.filter((t) => t.kind !== "issue" && !isDone(t));
  const done = tasks.filter(isDone);
  const item = (t: (typeof tasks)[number], icon: string, detail: string) => ({
    title: decodeEmoji(String(t.title ?? "")), icon, detail, target: { kind: "task", id: t.id },
  });
  return {
    content: [
      { title: "Open issues", items: issues.map((t) => item(t, "warning",
        [statusLabel(String(t.status || "triage")), ...(t.severity && t.severity !== "none" ? [severityLabel(String(t.severity))] : [])].join(", "))) },
      { title: "Open tasks", items: open.map((t) => item(t, "channel-tasks", columnNames.get(Number(t.column_id)) ?? "")) },
      { title: "Done", items: newest(done, "done_at").map((t) => item(t, "check", "")) },
    ],
    stats: [
      counted(open.length, "open task"), counted(issues.length, "open issue"),
      { value: done.length, label: "done" }, counted(comments.length, "comment"),
    ],
    members: tally([...tasks.map((t) => t.author_id), ...comments.map((c) => c.author_id), ...history.map((h) => h.actor_id)]),
    contribution: "change",
    texts: [
      ...tasks.map((t) => ({ text: `${t.title ?? ""}\n${t.notes ?? ""}\n${t.steps ?? ""}`, in: () => item(t, t.kind === "issue" ? "warning" : "channel-tasks", "") })),
      ...comments.map((c) => ({ text: String(c.body ?? ""), in: () => item(byId.get(Number(c.task_id))!, "comment", "comment") })),
    ],
  };
};
