// The one AI provider every plugin uses (docs/ai.md). A plugin names a model, or a role for when nobody picked one;
// this finds the sources that offer it (this device's own, the workspace's shared servers and the nodes that offer
// AI) and sends the request to the one that has it with the least waiting. Plugins never name a server.
import {
  llmBusy, llmComplete, llmContextSize, llmEmbed, llmModels, llmSeesPictures,
  type LlmMessage, type LlmOptions, type LlmReply, type LlmServer,
} from "../llm";
import { nodeLinkOf, type NodeLink } from "../../p2p/nodes";
import type { AiModelsReply, AiRunReply, AiRunRequest } from "../../p2p/nodeAi";
import { claudeBusy, claudeComplete, claudeModels, defaultClaudeModel } from "./anthropic";
import { aiChoice, aiEnabled, ownRoles, ownSources, sourceKey, workspaceAi, type AiRole, type AiSource } from "./settings";

export * from "./settings";

// What a request is for: a picked model, else the role's model. Without a workspace only this device's own AI is used.
export interface AiTarget { workspaceId?: string; model?: string; role?: AiRole }

type NodeRef = { link: NodeLink; peer: string; user: number };
interface Endpoint { source: AiSource; scope: "own" | "workspace"; apiKey: string | null; node?: NodeRef }

export class AiUnavailable extends Error {}

// The nodes of a workspace reached now, as sources. Those that offer nothing (or nothing to this member) list no models.
function nodeEndpoints(workspaceId: string): Endpoint[] {
  const link = nodeLinkOf(workspaceId);
  if (!link) return [];
  return [...link.onlineNodes()].map(([user, peer]) => ({
    source: { id: `node:${user}`, label: link.nodeName(user), kind: "openai", url: "" },
    scope: "workspace", apiKey: null, node: { link, peer, user },
  }));
}

async function endpoints(workspaceId?: string): Promise<Endpoint[]> {
  if (!aiEnabled()) throw new AiUnavailable("AI features are off on this device (Settings > Application).");
  const own = async () => Promise.all(ownSources().map(async (source) => ({ source, scope: "own" as const, apiKey: await sourceKey(source.id) })));
  if (!workspaceId) return own();
  const choice = aiChoice(workspaceId);
  const shared: Endpoint[] = choice === "own" ? [] : [
    ...(await workspaceAi(workspaceId)).sources.filter((s) => s.url).map((source) => ({ source, scope: "workspace" as const, apiKey: null })),
    ...nodeEndpoints(workspaceId),
  ];
  return choice === "workspace" ? shared : [...shared, ...await own()];
}

async function roleModel(role: AiRole | undefined, workspaceId?: string): Promise<string> {
  const wanted = role ? [role, ...(role === "embed" ? [] : ["smart" as const])] : ["smart" as const];
  const shared = workspaceId && aiChoice(workspaceId) !== "own" ? (await workspaceAi(workspaceId)).roles : {};
  const own = !workspaceId || aiChoice(workspaceId) !== "workspace" ? ownRoles() : {};
  for (const r of wanted) {
    const model = own[r]?.trim() || shared[r]?.trim();
    if (model) return model;
  }
  return "";
}

const server = (e: Endpoint, model?: string): LlmServer => ({ baseUrl: e.source.url, apiKey: e.apiKey ?? undefined, model });

type Listed = { id: string; busy: number; vision?: boolean; context?: number | null }[];
const listCache = new Map<string, { at: number; models: Promise<Listed> }>();
const listTtlMs = 60_000;
// Nodes say how busy they are when asked, so their lists are asked again sooner.
const nodeListTtlMs = 15_000;
// Requests this device has waiting at each node.
const sentToNode = new Map<string, number>();

const nodeKey = (node: NodeRef) => `node|${node.peer}`;

// The models one source offers; a failed list is asked again on the next request.
function listOf(e: Endpoint): Promise<Listed> {
  const key = e.node ? nodeKey(e.node) : `${e.source.kind}|${e.source.url}|${e.apiKey ?? ""}`;
  const cached = listCache.get(key);
  if (cached && Date.now() - cached.at < (e.node ? nodeListTtlMs : listTtlMs)) return cached.models;
  const models: Promise<Listed> = e.node ? e.node.link.aiModels(e.node.peer).then((reply: AiModelsReply) => reply.models)
    : e.source.kind === "anthropic" ? claudeModels(e.apiKey).then((list) => list.map((m) => ({ id: m.id, busy: 0, vision: m.seesPictures, context: m.contextSize })))
      : llmModels(server(e)).then((ids) => ids.map((id) => ({ id, busy: 0 })));
  models.catch(() => listCache.delete(key));
  listCache.set(key, { at: Date.now(), models });
  return models;
}

const modelsOf = async (e: Endpoint) => (await listOf(e).catch((): Listed => [])).map((m) => m.id);

async function busy(e: Endpoint, model: string): Promise<number> {
  if (e.node) return ((await listOf(e).catch((): Listed => [])).find((m) => m.id === model)?.busy ?? 0) + (sentToNode.get(e.node.peer) ?? 0);
  return e.source.kind === "anthropic" ? claudeBusy() : llmBusy(server(e));
}

interface Resolved { endpoint: Endpoint; model: string }

const isEmbeddingModel = (id: string) => /embed/i.test(id);

async function leastBusy(candidates: Endpoint[], model: string): Promise<Endpoint> {
  const loads = await Promise.all(candidates.map((e) => busy(e, model)));
  return candidates[loads.indexOf(Math.min(...loads))];
}

async function resolve(target: AiTarget): Promise<Resolved> {
  const all = await endpoints(target.workspaceId);
  if (!all.length) throw new AiUnavailable("No AI is set up for this. Add a model server in Settings > AI.");
  const offering = async (model: string) => {
    const found = await Promise.all(all.map(async (e) => ((await modelsOf(e)).includes(model) ? e : null)));
    return found.filter((e): e is Endpoint => !!e);
  };
  const picked = target.model?.trim();
  const fallback = await roleModel(target.role, target.workspaceId);
  for (const model of [picked, fallback].filter((m): m is string => !!m)) {
    const candidates = await offering(model);
    if (candidates.length) return { endpoint: await leastBusy(candidates, model), model };
  }
  if (picked || fallback) throw new AiUnavailable(`No AI source offers ${picked || fallback}.`);
  // Nothing picked: the first source that answers, with its first model that isn't for embeddings (a single llama.cpp
  // server serves just one, so its own; an AI Node or a node serves several). Sources that don't answer are passed
  // over, so a stale one in the list doesn't stop the others.
  const listed = await Promise.all(all.map((e) => (e.source.kind === "anthropic" && !e.node ? Promise.resolve([defaultClaudeModel]) : modelsOf(e))));
  for (const [i, e] of all.entries()) {
    const chat = listed[i].find((m) => !isEmbeddingModel(m));
    if (!chat) continue;
    const servesOne = !e.node && e.source.kind === "openai" && !e.source.aiNode && listed[i].length === 1;
    return { endpoint: e, model: servesOne ? "" : chat };
  }
  throw new AiUnavailable("No AI source answers with a chat model. Check them in Settings > AI, or pick a model for this role.");
}

// Stopping the signal stops the request on the node too.
async function askNode(node: NodeRef, request: AiRunRequest, signal?: AbortSignal): Promise<AiRunReply & { ok: true }> {
  signal?.throwIfAborted();
  const id = crypto.randomUUID();
  let onAbort = () => {};
  const stopped = new Promise<never>((_, reject) => {
    onAbort = () => {
      void node.link.aiStop(node.peer, id);
      reject(signal?.reason);
    };
  });
  signal?.addEventListener("abort", onAbort, { once: true });
  sentToNode.set(node.peer, (sentToNode.get(node.peer) ?? 0) + 1);
  try {
    const reply = await Promise.race([node.link.aiRun(node.peer, { ...request, id }), stopped]);
    if (!reply?.ok) throw new Error(`${node.link.nodeName(node.user)}: ${reply?.error ?? "no answer"}`);
    return reply;
  } finally {
    signal?.removeEventListener("abort", onAbort);
    sentToNode.set(node.peer, (sentToNode.get(node.peer) ?? 1) - 1);
  }
}

// The models this member can use now, for model pickers.
export async function aiModelNames(workspaceId?: string): Promise<string[]> {
  const lists = await Promise.all((await endpoints(workspaceId)).map(modelsOf));
  return [...new Set(lists.flat())];
}

// The nodes reached now that offer this member models, with them, for Workspace settings > AI.
export async function aiNodeOffers(workspaceId: string): Promise<{ name: string; models: string[] }[]> {
  return Promise.all(nodeEndpoints(workspaceId).map(async (e) => ({ name: e.source.label, models: await modelsOf(e) })));
}

export async function aiComplete(target: AiTarget, messages: LlmMessage[], options: LlmOptions = {}): Promise<LlmReply> {
  const { endpoint, model } = await resolve(target);
  if (endpoint.node) {
    const { schema, maxTokens, temperature, signal } = options;
    const { reply } = await askNode(endpoint.node, { kind: "chat", model, messages, schema, maxTokens, temperature }, signal);
    if (!reply) throw new Error("The node sent no answer.");
    return reply;
  }
  if (endpoint.source.kind === "anthropic") return claudeComplete(endpoint.apiKey, model, messages, options);
  return llmComplete(server(endpoint, model), messages, options);
}

export async function aiJson<T>(target: AiTarget, messages: LlmMessage[], schema: Record<string, unknown>,
  options: Omit<LlmOptions, "schema"> = {}): Promise<{ value: T; reply: LlmReply }> {
  const reply = await aiComplete(target, messages, { ...options, schema });
  return { value: JSON.parse(reply.text) as T, reply };
}

const listed = async (e: Endpoint, model: string) => (await listOf(e).catch((): Listed => [])).find((m) => m.id === model);

export async function aiSeesPictures(target: AiTarget): Promise<boolean> {
  const { endpoint, model } = await resolve(target);
  if (endpoint.node || endpoint.source.kind === "anthropic") return (await listed(endpoint, model))?.vision ?? false;
  return llmSeesPictures(server(endpoint, model));
}

export async function aiContextSize(target: AiTarget): Promise<number | null> {
  const { endpoint, model } = await resolve(target).catch(() => ({ endpoint: null, model: "" }));
  if (!endpoint) return null;
  if (endpoint.node || endpoint.source.kind === "anthropic") return (await listed(endpoint, model))?.context ?? null;
  return llmContextSize(server(endpoint, model));
}

// Needs an embedding model, picked or the Embeddings role's: a chat model's server can't be asked instead.
export async function aiEmbed(target: AiTarget, texts: string[], signal?: AbortSignal): Promise<number[][]> {
  const role = target.role ?? "embed";
  if (!target.model?.trim() && !(await roleModel(role, target.workspaceId))) throw new AiUnavailable("No embedding model is set.");
  const { endpoint, model } = await resolve({ ...target, role });
  if (endpoint.node) return (await askNode(endpoint.node, { kind: "embed", model, texts }, signal)).vectors ?? [];
  if (endpoint.source.kind === "anthropic") throw new AiUnavailable("Claude has no embedding models; pick one on another source.");
  return llmEmbed(server(endpoint, model), texts, signal);
}

// Which model and source a target goes to, for showing people ("qwen3-8b on Home server").
export async function aiDescribe(target: AiTarget): Promise<string> {
  const { endpoint, model } = await resolve(target);
  const where = endpoint.source.label || endpoint.source.url || "Claude";
  return `${model ? `\`${model}\`` : "the server's own model"} on ${where}${endpoint.scope === "workspace" ? " (the workspace's)" : ""}`;
}
