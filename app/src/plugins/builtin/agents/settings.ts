// What the agents plugin shares across a workspace, in the bots plugin's bots_defaults (Workspace settings > Plugins).
import type { PluginClient } from "../../../api/client";

export const agentsPluginId = "makework.agents";
export const stepsDefaultKey = "maxSteps";

export const workspaceDefault = async (bots: Pick<PluginClient, "read">, key: string): Promise<string> =>
  String((await bots.read("bots_defaults", { key }).catch(() => []))[0]?.value ?? "").trim();
