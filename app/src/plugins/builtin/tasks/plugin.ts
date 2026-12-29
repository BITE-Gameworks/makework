// What the built-in plugin and its workspace package (package.ts) share: links and overview.
import { decodeEmoji } from "../../../markdown/emoji";
import type { ClientPlugin, PluginManifest } from "../../types";
import { addIssue, addTask, columnsOf, editTask, getTask, severityLabel, statusLabel } from "./data";
import packageManifest from "./manifest.json";
import { tasksOverview } from "./overview";

export const tasksCore: ClientPlugin = {
  manifest: {
    ...(packageManifest as Pick<PluginManifest, "id" | "name" | "version" | "description" | "author" | "minApp" | "data">),
    icon: "channel-tasks",
    contributes: {
      channelTypes: [
        { id: "tasks", label: "Tasks", description: "A board of tasks, or a list of issues", icon: "channel-tasks", loader: "board" },
      ],
    },
  },
  datasets: {
    tasks: {
      work: {
        label: "Tasks and issues",
        async read({ api, channel, users }, categories) {
          const where = { channel_id: channel.id };
          const [tasks, columns] = await Promise.all([api.read("tasks_tasks", where), api.read("tasks_columns", where)]);
          categories?.({ status: columns.filter((c) => !c.deleted).sort((a, b) => Number(a.position) - Number(b.position))
            .map((c) => decodeEmoji(String(c.name))) });
          const names = new Map(columns.map((c) => [c.id, decodeEmoji(String(c.name))]));
          return tasks.filter((t) => !t.deleted).map((t) => ({
            title: decodeEmoji(String(t.title)), kind: String(t.kind || "task"),
            status: t.kind === "issue" ? statusLabel(String(t.status || "triage")) : names.get(Number(t.column_id)) ?? "Unknown",
            severity: String(t.severity || "none"), author: users.get(Number(t.author_id)).displayName,
            created: String(t.created_at).slice(0, 10), completed: t.done_at ? String(t.done_at).slice(0, 10) : null,
            done: !!t.done_at || t.status === "resolved", archived: !!t.archived_at,
          }));
        },
      },
    },
  },
  preview: {
    tasks: {
      label: "Assigned to me", icon: "channel-tasks",
      async items(context) {
        const me = context.users.me();
        if (me === null) return [];
        const tasks = (await context.rows("tasks_tasks")).filter((t) =>
          !t.deleted && !t.done_at && !t.archived_at && t.status !== "resolved");
        const columns = new Map((await context.rows("tasks_columns")).map((c) => [c.id, String(c.name)]));
        const assignments = await context.rows("tasks_assignees", { column: "task_id", ids: tasks.map((t) => t.id) });
        const mine = new Set(assignments.filter((a) => a.user_id === me).map((a) => a.task_id));
        const assigned = tasks.filter((t) => mine.has(t.id) || t.assignee_id === me);
        if (!assigned.length) return [];
        const comments = await context.rows("tasks_comments", { column: "task_id", ids: assigned.map((t) => t.id) });
        const latest = new Map<number, typeof comments[number]>();
        for (const comment of comments) {
          const id = Number(comment.task_id);
          if (!comment.deleted && comment.id > (latest.get(id)?.id ?? 0)) latest.set(id, comment);
        }
        const author = (id: unknown) => context.users.get(Number(id)).displayName;
        return assigned.sort((a, b) => b.id - a.id).map((t) => {
          const issue = t.kind === "issue";
          const comment = latest.get(t.id);
          const sections = [{
            label: [t.author_id && "By " + author(t.author_id), issue && t.severity && severityLabel(String(t.severity)),
              String(t.created_at || "").slice(0, 10)].filter(Boolean).join(" · ") || "Description",
            body: decodeEmoji(String(t.notes || "")) || "No description",
          }];
          if (t.steps) sections.push({ label: "Steps to reproduce", body: decodeEmoji(String(t.steps)) });
          if (comment) sections.push({ label: "Latest comment by " + author(comment.author_id), body: decodeEmoji(String(comment.body)) });
          return {
            id: t.id, sections, title: decodeEmoji(String(t.title)), icon: issue ? "warning" : "channel-tasks",
            detail: issue ? statusLabel(String(t.status || "triage")) : columns.get(Number(t.column_id)) ?? "Task",
            target: { kind: "task", id: t.id },
          };
        });
      },
    },
  },
  share: {
    tasks: {
      accepts: ["text", "link"],
      label: "Make a task",
      async receive(item, { api, channel }) {
        if (item.kind === "files") throw new Error("Task boards don't take files this way.");
        const notes = item.kind === "text" ? item.text : item.url;
        const title = ((item.title ?? "").trim() || notes.trim().split("\n")[0]).slice(0, 120);
        const columns = await columnsOf(api, channel.id);
        if (!columns.length) {
          await addIssue(api, channel.id, { title, severity: "medium", steps: notes });
          return `Added an issue to #${channel.name}.`;
        }
        const { id } = await addTask(api, channel.id, title, null);
        await editTask(api, { id, title, notes });
        return `Added a task to #${channel.name}.`;
      },
    },
  },
  overview: { tasks: tasksOverview },
  links: {
    tasks: {
      async resolve(target, ctx) {
        if (target.kind !== "task") return null;
        const task = await getTask(ctx.api, Number(target.id));
        return { title: task.title, icon: task.doneAt ? "check" : "channel-tasks" };
      },
      async search(query, ctx) {
        const tasks = (await ctx.api.read("tasks_tasks", { channel_id: ctx.channel.id }))
          .filter((t) => t.deleted !== true && !t.archived_at && t.kind !== "issue");
        return tasks.filter((t) => decodeEmoji(String(t.title)).toLowerCase().includes(query)).slice(0, 5).map((t) => ({
          kind: "task", id: Number(t.id), title: decodeEmoji(String(t.title)), icon: t.done_at ? "check" : "channel-tasks",
        }));
      },
    },
  },
};
