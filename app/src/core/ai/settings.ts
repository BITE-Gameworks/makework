// AI settings (docs/ai.md): this device's own sources and role models, which AI it uses in each workspace, and the
// workspace's shared ones (workspace_settings rows "ai.sources" and "ai.roles"). Keys stay in this device's secret store.
import { createStore } from "solid-js/store";
import { forgetToken, getToken, setToken } from "../secrets";
import { readJson, writeJson } from "../storage";
import { workspaceApi } from "../workspaces";

export type AiRole = "fast" | "smart" | "code" | "embed" | "vision";
export const aiRoles: { id: AiRole; label: string; hint: string }[] = [
  { id: "smart", label: "Smart", hint: "Agents and anything that needs the best answer." },
  { id: "fast", label: "Fast", hint: "Short jobs like tags and summaries." },
  { id: "code", label: "Code", hint: "Suggestions while typing code." },
  { id: "vision", label: "Pictures", hint: "Looking at pictures, when the smart model can't." },
  { id: "embed", label: "Embeddings", hint: "Meaning-based search (an embedding model)." },
];

// "openai" is any OpenAI-compatible server: llama.cpp, Ollama, LM Studio, vLLM, OpenRouter, OpenAI itself.
export type AiSourceKind = "openai" | "anthropic";
// `aiNode`: an AI Node (docs/ai.md) this device paired with; its key is the pairing token.
export interface AiSource { id: string; label: string; kind: AiSourceKind; url: string; aiNode?: boolean }
// Whose AI a workspace uses on this device: own, the workspace's, or the workspace's then own.
export type AiChoice = "own" | "workspace" | "both";

interface DeviceAi {
  enabled: boolean;
  sources: AiSource[];
  roles: Partial<Record<AiRole, string>>;
  workspaces: Record<string, AiChoice>;
  // The desktop app runs an AI Node itself (Settings > AI > Run AI on this computer).
  hostNode?: boolean;
}

const storeKey = "mw.ai";
const [device, setDevice] = createStore<DeviceAi>({ enabled: false, sources: [], roles: {}, workspaces: {}, ...readJson(storeKey, {}) });
const save = () => writeJson(storeKey, device);

export const aiEnabled = () => device.enabled;
export function setAiEnabled(on: boolean): void {
  setDevice("enabled", on);
  save();
}

export const hostsAiNode = () => !!device.hostNode;
export function setHostsAiNode(on: boolean): void {
  setDevice("hostNode", on);
  save();
}

export const ownSources = () => device.sources;
export const ownRoles = () => device.roles;
export const aiChoice = (workspaceId: string): AiChoice => device.workspaces[workspaceId] ?? "both";

export function setAiChoice(workspaceId: string, choice: AiChoice): void {
  setDevice("workspaces", workspaceId, choice);
  save();
}

export function setOwnRole(role: AiRole, model: string): void {
  setDevice("roles", role, model.trim() || undefined);
  save();
}

export const newSourceId = () => `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export function saveOwnSource(source: AiSource): void {
  const at = device.sources.findIndex((s) => s.id === source.id);
  setDevice("sources", at < 0 ? device.sources.length : at, { ...source });
  save();
}

export async function removeOwnSource(id: string): Promise<void> {
  setDevice("sources", (list) => list.filter((s) => s.id !== id));
  save();
  await forgetToken(keyHost(id));
}

const keyHost = (sourceId: string) => `ai:${sourceId}`;
export const sourceKey = (sourceId: string) => getToken(keyHost(sourceId));
export const setSourceKey = async (sourceId: string, key: string) =>
  key.trim() ? setToken(keyHost(sourceId), key.trim()) : forgetToken(keyHost(sourceId));

// The workspace's shared AI. Its sources are addresses only: a workspace never syncs keys.
export interface WorkspaceAi { sources: AiSource[]; roles: Partial<Record<AiRole, string>> }

const parse = <T>(text: unknown, fallback: T): T => {
  try {
    return text ? (JSON.parse(String(text)) as T) : fallback;
  } catch {
    return fallback;
  }
};

export async function workspaceAi(workspaceId: string): Promise<WorkspaceAi> {
  const rows = await Promise.resolve().then(() => workspaceApi(workspaceId).plugin("workspace").read("workspace_settings")).catch(() => []);
  const value = (key: string) => rows.find((r) => r.key === key)?.value;
  const sources = parse<AiSource[]>(value("ai.sources"), [])
    .filter((s) => s && typeof s.url === "string")
    .map((s) => ({ id: String(s.id), label: String(s.label ?? ""), kind: "openai" as const, url: s.url.trim() }));
  return { sources, roles: parse(value("ai.roles"), {}) };
}

export async function setWorkspaceAi(workspaceId: string, ai: WorkspaceAi): Promise<void> {
  const api = workspaceApi(workspaceId).plugin("workspace");
  const sources = ai.sources.map(({ id, label, url }) => ({ id, label, url }));
  const roles = Object.fromEntries(Object.entries(ai.roles).filter(([, model]) => model?.trim()));
  await api.call("set", { key: "ai.sources", value: sources.length ? JSON.stringify(sources) : "" });
  await api.call("set", { key: "ai.roles", value: Object.keys(roles).length ? JSON.stringify(roles) : "" });
}
