// Sharing this device's AI Nodes with a workspace (docs/ai.md): which ones, who may share there, and what answers the
// members (p2p/memberAi.ts).
import { aiSharersKey } from "../../system/workspace";
import { allowedSharers } from "../../p2p/memberAi";
import { readJson, writeJson } from "../storage";
import { workspaceApi } from "../workspaces";
import { AiServer } from "./serve";
import { aiEnabled, ownSources, sharedSourceIds, sourceKey, type AiSource } from "./settings";

export const sharedSources = (workspaceId: string): AiSource[] =>
  aiEnabled() ? ownSources().filter((s) => s.aiNode && sharedSourceIds(workspaceId).includes(s.id)) : [];

export const sourceName = (source: AiSource) => source.label || "AI Node";

export function sharingServer(workspaceId: string): { names: () => string[]; server: AiServer } {
  const usageKey = `mw.aiUsage.${workspaceId}`;
  const server: AiServer = new AiServer(
    () => Promise.all(sharedSources(workspaceId).map(async (s) => ({ name: sourceName(s), kind: "openai" as const, url: s.url, key: await sourceKey(s.id) ?? undefined }))),
    () => writeJson(usageKey, server.usageToday()),
  );
  server.addUsage(readJson<Record<string, number>>(usageKey, {}));
  return { names: () => sharedSources(workspaceId).map(sourceName), server };
}

const settings = (workspaceId: string) => workspaceApi(workspaceId).plugin("workspace");

// The members whose shared AI Nodes the others use; changing them needs "Manage AI".
export async function readSharers(workspaceId: string): Promise<number[]> {
  return allowedSharers((await settings(workspaceId).read("workspace_settings", { key: aiSharersKey }))[0]?.value);
}

export async function allowSharer(workspaceId: string, user: number, allowed: boolean): Promise<void> {
  const others = (await readSharers(workspaceId)).filter((id) => id !== user);
  const next = allowed ? [...others, user] : others;
  await settings(workspaceId).call("set", { key: aiSharersKey, value: next.length ? JSON.stringify(next) : "" });
}
