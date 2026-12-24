import { lazyView } from "../../solid";
import type { ClientPlugin } from "../../types";
import { tasksSkills, tasksIndex } from "./agentSkills";
import { tasksCore } from "./plugin";

export const tasksPlugin: ClientPlugin = {
  ...tasksCore,
  channelViews: { tasks: lazyView(() => import("./TasksView")) },
  agentSkills: { tasks: [...tasksSkills] },
  agentIndex: { tasks: tasksIndex },
};

// The plugin's .mwp, which the workspace shares with members whose app has an older tasks (decision 0058).
export async function tasksPackage(): Promise<Uint8Array> {
  const { default: url } = await import("virtual:mwp/tasks");
  return new Uint8Array(await (await fetch(url)).arrayBuffer());
}
