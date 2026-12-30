// AI settings (docs/ai.md): this device's own sources and role models, which AI it uses in each workspace, and the
// workspace's shared ones (workspace_settings rows "ai.sources" and "ai.roles"). Keys stay in this device's secret store.
import { createStore } from "solid-js/store";
import { forgetToken, getToken, setToken } from "../secrets";
import { readJson, writeJson } from "../storage";
import { workspaceApi } from "../workspaces";

// Kinds of AI, each with its own switch under Use AI features.
export type AiKind = "text" | "image" | "audio" | "speech";
export const aiKinds: { id: AiKind; label: string; hint: string }[] = [
  { id: "text", label: "Language models", hint: "Agentic bots, code suggestions, bookmark tags and summaries." },
  { id: "image", label: "Image generation", hint: "Making and changing pictures in Image channels, and image bots." },
  { id: "audio", label: "Audio generation", hint: "Making and changing music, sound effects and speech in Audio and Video channels." },
  { id: "speech", label: "Speech to text", hint: "Subtitles from what is said, in Video channels. Runs on this device." },
];

export type AiRole = "small" | "fast" | "smart" | "code" | "embed" | "vision" | "image";
export const aiRoles: { id: AiRole; label: string; hint: string; kind: AiKind }[] = [
  { id: "smart", label: "Smart", hint: "Agents and anything that needs the best answer.", kind: "text" },
  { id: "fast", label: "Fast", hint: "Short jobs like summaries.", kind: "text" },
  { id: "small", label: "Small", hint: "Tiny jobs like tagging: a small model with a short context, else the Fast one.", kind: "text" },
  { id: "code", label: "Code", hint: "Suggestions while typing code.", kind: "text" },
  { id: "vision", label: "Pictures", hint: "Looking at pictures, when the smart model can't.", kind: "text" },
  { id: "embed", label: "Embeddings", hint: "Meaning-based search (an embedding model).", kind: "text" },
  { id: "image", label: "Images", hint: "Making pictures (an image model on an AI Node).", kind: "image" },
];

export const isEmbeddingModel = (id: string) => /embed/i.test(id);
// The chat model to take when nobody picked one: one tuned to follow instructions before the others, null for none.
export function usualChatModel(models: readonly string[]): string | null {
  const chat = models.filter((id) => !isEmbeddingModel(id));
  return chat.find((id) => /instruct|(^|[-_.:/])(it|chat)($|[-_.:/])/i.test(id)) ?? chat[0] ?? null;
}

// "openai" is any OpenAI-compatible server: llama.cpp, Ollama, LM Studio, vLLM, OpenRouter, OpenAI itself.
export type AiSourceKind = "openai" | "anthropic";
// `aiNode`: an AI Node (docs/ai.md) this device paired with; its key is the pairing token.
export interface AiSource { id: string; label: string; kind: AiSourceKind; url: string; aiNode?: boolean }
// Whose AI a workspace uses on this device: own, the workspace's, or the workspace's then own.
export type AiChoice = "own" | "workspace" | "both";

interface DeviceAi {
  enabled: boolean;
  // Kinds turned off under Use AI features; missing means on.
  off?: Partial<Record<AiKind, boolean>>;
  sources: AiSource[];
  roles: Partial<Record<AiRole, string>>;
  // The source each role's model was picked at (core/ai `Endpoint.place`); missing: any that offers it.
  rolePlaces?: Partial<Record<AiRole, string>>;
  workspaces: Record<string, AiChoice>;
  // The desktop app runs an AI Node itself (Settings > AI > Run AI on this computer).
  hostNode?: boolean;
  hostNodeLan?: boolean;
  // The AI Nodes (source ids) this device shares with each workspace.
  shared?: Record<string, string[]>;
}

const storeKey = "mw.ai";
const [device, setDevice] = createStore<DeviceAi>({ enabled: false, sources: [], roles: {}, workspaces: {}, ...readJson(storeKey, {}) });
const save = () => writeJson(storeKey, device);

export const aiEnabled = () => device.enabled;
export function setAiEnabled(on: boolean): void {
  setDevice("enabled", on);
  save();
}

// Whether this kind of AI may be used and its features shown on this device.
export const aiOn = (kind: AiKind) => device.enabled && !device.off?.[kind];
export function setAiKindOn(kind: AiKind, on: boolean): void {
  setDevice("off", (off) => ({ ...off, [kind]: !on }));
  save();
}

export const hostsAiNode = () => !!device.hostNode;
export function setHostsAiNode(on: boolean): void {
  setDevice("hostNode", on);
  save();
}

// Undefined until chosen in the app.
export const aiNodeLan = () => device.hostNodeLan;
export function setAiNodeLan(on: boolean): void {
  setDevice("hostNodeLan", on);
  save();
}

export const ownSources = () => device.sources;
export const ownRoles = () => device.roles;
export const ownRolePlace = (role: AiRole) => device.rolePlaces?.[role];
export const aiChoice = (workspaceId: string): AiChoice => device.workspaces[workspaceId] ?? "both";
// What decides on this device which model a role gets in a workspace's work: another one may answer once it changes.
export const roleChoiceKey = (role: AiRole, workspaceId: string): string =>
  JSON.stringify([aiChoice(workspaceId), ownRoles()[role], ownRolePlace(role), ownRoles().smart, ownRolePlace("smart"), ownSources()]);

export function setAiChoice(workspaceId: string, choice: AiChoice): void {
  setDevice("workspaces", workspaceId, choice);
  save();
}

export const sharedSourceIds = (workspaceId: string): string[] => device.shared?.[workspaceId] ?? [];
export function setSourceShared(workspaceId: string, sourceId: string, on: boolean): void {
  const others = sharedSourceIds(workspaceId).filter((id) => id !== sourceId);
  setDevice("shared", (all) => ({ ...all, [workspaceId]: on ? [...others, sourceId] : others }));
  save();
}

export function setOwnRole(role: AiRole, model: string, place?: string): void {
  setDevice("roles", role, model.trim() || undefined);
  setDevice("rolePlaces", (all) => ({ ...all, [role]: model.trim() ? place : undefined }));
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
  heldKeys.delete(id);
  await forgetToken(keyHost(id));
}

const keyHost = (sourceId: string) => `ai:${sourceId}`;
// Keys kept only while the app runs: the AI Node on this computer's, which the app reads again at each start, where
// there is no keychain.
const heldKeys = new Map<string, string>();
export const sourceKey = async (sourceId: string) => heldKeys.get(sourceId) ?? getToken(keyHost(sourceId));
export async function setSourceKey(sourceId: string, key: string): Promise<void> {
  await (key.trim() ? setToken(keyHost(sourceId), key.trim()) : forgetToken(keyHost(sourceId)));
  heldKeys.delete(sourceId);
}
export const holdSourceKey = (sourceId: string, key: string) => void heldKeys.set(sourceId, key);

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
