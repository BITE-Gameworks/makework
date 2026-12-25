// What the agents plugin shares across a workspace, in the bots plugin's bots_defaults (Workspace settings > Plugins).
import type { PluginClient } from "../../../api/client";

export const agentsPluginId = "makework.agents";
export const stepsDefaultKey = "maxSteps";
export const tokensDefaultKey = "tokenCap";
// What a workspace's limit is until someone sets one.
export const startingTokenLimit = 50_000;

export const workspaceDefault = async (bots: Pick<PluginClient, "read">, key: string): Promise<string> =>
  String((await bots.read("bots_defaults", { key }).catch(() => []))[0]?.value ?? "").trim();

// The most tokens a job of an agent without a limit of its own may use.
export async function workspaceTokenLimit(bots: Pick<PluginClient, "read">): Promise<number> {
  const set = Number(await workspaceDefault(bots, tokensDefaultKey));
  return Number.isFinite(set) && set > 0 ? set : startingTokenLimit;
}
