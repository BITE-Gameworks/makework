// What the built-in plugin and its workspace package (package.ts) share: the view, links and overview.
import { decodeEmoji } from "../../../markdown/emoji";
import { solidView } from "../../solid";
import type { ClientPlugin, PluginManifest } from "../../types";
import { getTask } from "./data";
import packageManifest from "./manifest.json";
import { tasksOverview } from "./overview";
import TasksView from "./TasksView";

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
  channelViews: { tasks: solidView(TasksView) },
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
