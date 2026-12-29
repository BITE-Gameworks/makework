// The one AI provider every plugin uses (docs/ai.md). A plugin names a model, or a role for when nobody picked one;
// this finds the sources that offer it (this device's own, the workspace's shared servers and the nodes that offer
// AI) and sends the request to the one that has it with the least waiting. Plugins never name a server.
import {
  jsonOf, llmBusy, llmComplete, llmContextSize, llmEmbed, llmModels, llmSeesPictures, withText,
  type LlmMessage, type LlmOptions, type LlmReply, type LlmServer,
} from "../llm";
import { ShownError } from "../../api/client";
import { imageGenerate, imageModels, imageUpscale, setImagePicture, type ImageGenRequest, type ImageModelInfo, type ImageServer, type OnImageProgress } from "../imageGen";
import { addAudioVoice, audioGenerate, audioModels, audioVoices, removeAudioVoice, type AudioGenRequest, type AudioModelInfo, type MadeAudio } from "../audioGen";
import type { NewVoice, SavedVoice } from "../savedVoice";
import { videoGenerate, videoModels, type VideoGenRequest, type VideoModelInfo } from "../videoGen";
import { base64Of, blobOf } from "../mediaJob";
import { memberAiLinkOf } from "../../p2p/memberAi";
import { nodeLinkOf, type NodeLink } from "../../p2p/nodes";
import type { AiModelsReply, AiRunReply, AiRunRequest, SentFile } from "../../p2p/nodeAi";
import { pageWaitMs, readPageAnswer, type PageAnswer, type PageAsk } from "../pageStream";
import { serverPage, serverRead, serverSearch, webOffers } from "../searchServer";
import { readSearchReply, readWebPage, type SearchQuery, type SearchReply, type WebPageText } from "../searchResults";
import { isConnected, workspaceList } from "../workspaces";
import { localAiNode, sameServer } from "./aiNode";
import { claudeBusy, claudeComplete, claudeModels, defaultClaudeModel } from "./anthropic";
import { aiChoice, aiEnabled, aiOn, ownRoles, ownSources, sourceKey, workspaceAi, isEmbeddingModel, usualChatModel, type AiKind, type AiRole, type AiSource } from "./settings";

export * from "./settings";

// What a request is for: a picked model, else the role's model. Without a workspace only this device's own AI is used.
export interface AiTarget { workspaceId?: string; model?: string; role?: AiRole }

// What answers over the mesh: a workspace's node, or a member's device sharing its AI Node.
type AiLink = Pick<NodeLink, "aiModels" | "aiRun" | "aiStop" | "aiProgress" | "nodeName">;
type NodeRef = { link: AiLink; peer: string; user: number };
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

// The AI Nodes members share in the workspace now. One of this account's own devices counts as a member's too.
function sharedEndpoints(workspaceId: string): Endpoint[] {
  const link = memberAiLinkOf(workspaceId);
  return (link?.usable() ?? []).map(({ peer, user, names }) => ({
    source: { id: `member:${peer}`, label: names.join(", "), kind: "openai", url: "" },
    scope: "workspace", apiKey: null, node: { link: link!, peer, user },
  }));
}

const kindOff: Record<AiKind, string> = {
  text: "Language models are off on this device (Settings > Application).",
  image: "Image generation is off on this device (Settings > Application).",
  audio: "Audio generation is off on this device (Settings > Application).",
  speech: "Speech to text is off on this device (Settings > Application).",
};

async function endpoints(workspaceId?: string, kind: AiKind = "text"): Promise<Endpoint[]> {
  if (!aiOn(kind)) throw new AiUnavailable(kindOff[kind]);
  return allEndpoints(workspaceId);
}

async function allEndpoints(workspaceId?: string): Promise<Endpoint[]> {
  const own = async () => Promise.all(ownSources().map(async (source) => ({ source, scope: "own" as const, apiKey: await sourceKey(source.id) })));
  if (!workspaceId) return own();
  const choice = aiChoice(workspaceId);
  const shared: Endpoint[] = choice === "own" ? [] : [
    ...(await workspaceAi(workspaceId)).sources.filter((s) => s.url).map((source) => ({ source, scope: "workspace" as const, apiKey: null })),
    ...nodeEndpoints(workspaceId),
    ...sharedEndpoints(workspaceId),
  ];
  return choice === "workspace" ? shared : [...shared, ...await own()];
}

// The roles a role's work goes to when it has no model of its own.
function fallbackRoles(role: AiRole): AiRole[] {
  if (role === "embed" || role === "image") return [];
  return role === "small" ? ["fast", "smart"] : ["smart"];
}

// Whether a role has a model of its own, not one it falls back to.
export async function aiRoleSet(role: AiRole, workspaceId?: string): Promise<boolean> {
  const shared = workspaceId && aiChoice(workspaceId) !== "own" ? (await workspaceAi(workspaceId)).roles : {};
  const own = !workspaceId || aiChoice(workspaceId) !== "workspace" ? ownRoles() : {};
  return !!(own[role]?.trim() || shared[role]?.trim());
}

// The models that stand for a role, the first choice first: each role's own before the ones it falls back to.
async function roleModels(role: AiRole | undefined, workspaceId?: string): Promise<string[]> {
  const wanted = role ? [role, ...fallbackRoles(role)] : ["smart" as const];
  const shared = workspaceId && aiChoice(workspaceId) !== "own" ? (await workspaceAi(workspaceId)).roles : {};
  const own = !workspaceId || aiChoice(workspaceId) !== "workspace" ? ownRoles() : {};
  return [...new Set(wanted.flatMap((r) => [own[r]?.trim(), shared[r]?.trim()]))].filter((model): model is string => !!model);
}

export async function roleModel(role: AiRole | undefined, workspaceId?: string): Promise<string> {
  return (await roleModels(role, workspaceId))[0] ?? "";
}

const server = (e: Endpoint, model?: string): LlmServer => ({ baseUrl: e.source.url, apiKey: e.apiKey ?? undefined, model });

type Listed = { id: string; busy: number; vision?: boolean; context?: number | null }[];
const listCache = new Map<string, { at: number; models: Promise<Listed> }>();
const listTtlMs = 60_000;
// Nodes say how busy they are when asked, so their lists are asked again sooner.
const nodeListTtlMs = 15_000;
const nodeProgressMs = 1000;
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
  const fallbacks = await roleModels(target.role, target.workspaceId);
  const fallback = fallbacks[0];
  // A role's model may be shared in another workspace only, so the next choice is tried too.
  for (const model of [picked, ...fallbacks].filter((m): m is string => !!m)) {
    const candidates = await offering(model);
    if (candidates.length) return { endpoint: await leastBusy(candidates, model), model };
  }
  if (picked || fallback) {
    const answers = await Promise.all(all.map((e) => listOf(e).then(() => true, () => false)));
    if (answers.includes(false)) throw new AiUnavailable(`${picked || fallback} isn't available yet: an AI source isn't answering. It may still be starting.`);
    throw new AiUnavailable(`No AI source offers ${picked || fallback}.`);
  }
  // Nothing picked: the first source that answers, with a chat model of it (usualChatModel; a single llama.cpp
  // server serves just one, so its own; an AI Node or a node serves several). Sources that don't answer are passed
  // over, so a stale one in the list doesn't stop the others.
  const listed = await Promise.all(all.map((e) => (e.source.kind === "anthropic" && !e.node ? Promise.resolve([defaultClaudeModel]) : modelsOf(e))));
  for (const [i, e] of all.entries()) {
    const chat = usualChatModel(listed[i]);
    if (!chat) continue;
    const servesOne = !e.node && e.source.kind === "openai" && !e.source.aiNode && listed[i].length === 1;
    return { endpoint: e, model: servesOne ? "" : chat };
  }
  throw new AiUnavailable("No AI source answers with a chat model. Check them in Settings > AI, or pick a model for this role.");
}

// Stopping the signal stops the request on the node too.
// Asks a node how far an image request is until `done` is aborted or it doesn't answer.
async function followNode(node: NodeRef, id: string, onProgress: OnImageProgress, done: AbortSignal): Promise<void> {
  while (!done.aborted) {
    await new Promise((r) => setTimeout(r, nodeProgressMs));
    if (done.aborted) return;
    const progress = await node.link.aiProgress(node.peer, id);
    if (progress && !done.aborted) onProgress(progress);
  }
}

async function askNode(node: NodeRef, request: AiRunRequest, signal?: AbortSignal, onProgress?: OnImageProgress): Promise<AiRunReply & { ok: true }> {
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
  // Showing a web page keeps no model busy.
  const load = request.kind === "page" ? 0 : 1;
  sentToNode.set(node.peer, (sentToNode.get(node.peer) ?? 0) + load);
  const done = new AbortController();
  if (onProgress) void followNode(node, id, onProgress, done.signal).catch(() => {});
  try {
    const reply = await Promise.race([node.link.aiRun(node.peer, { ...request, id }), stopped]);
    if (!reply?.ok) throw new ShownError(`${node.link.nodeName(node.user)}: ${reply?.error ?? "no answer"}`);
    return reply;
  } finally {
    done.abort();
    signal?.removeEventListener("abort", onAbort);
    sentToNode.set(node.peer, (sentToNode.get(node.peer) ?? load) - load);
  }
}

function sourceName({ source }: Endpoint) {
  if (source.label.trim()) return source.label.trim();
  if (source.kind === "anthropic") return "Claude";
  try {
    return new URL(source.url).host || "AI Node";
  } catch {
    return source.aiNode ? "AI Node" : "OpenAI-compatible";
  }
}

function modelSources(all: Endpoint[], lists: string[][]) {
  const names = new Map<string, Set<string>>();
  for (const [i, models] of lists.entries()) {
    const label = sourceName(all[i]);
    for (const id of models) {
      if (!names.has(id)) names.set(id, new Set());
      names.get(id)!.add(label);
    }
  }
  return names;
}

export async function aiModelOptions(workspaceId?: string) {
  const all = await endpoints(workspaceId);
  const names = modelSources(all, await Promise.all(all.map(modelsOf)));
  return [...names].map(([value, labels]) => ({ value, detail: [...labels].join(", ") }));
}

// For settings that hold in every workspace: this device's own models and those offered in the workspaces open now.
export async function aiModelOptionsAnywhere() {
  const lists = await Promise.all([undefined, ...workspaceList().filter((w) => isConnected(w.id)).map((w) => w.id)].map((id) => aiModelOptions(id).catch(() => [])));
  const sources = new Map<string, Set<string>>();
  for (const { value, detail } of lists.flat()) {
    const known = sources.get(value) ?? new Set<string>();
    sources.set(value, known);
    detail.split(", ").forEach((name) => known.add(name));
  }
  return [...sources].map(([value, names]) => ({ value, detail: [...names].join(", ") }));
}

export async function aiModelNames(workspaceId?: string): Promise<string[]> {
  return (await aiModelOptions(workspaceId)).map((m) => m.value);
}

// The chat models this member can use now, and the one a role goes to ("" when that is a server's own, null for none).
export async function aiChatModels(role: AiRole, workspaceId?: string) {
  const [options, usual] = await Promise.all([aiModelOptions(workspaceId), resolve({ role, workspaceId }).then((r) => r.model, () => null)]);
  const chat = options.filter((m) => !isEmbeddingModel(m.value));
  const sources = Object.fromEntries(chat.map((m) => [m.value, m.detail]));
  return { models: chat.map((m) => m.value).sort((a, b) => a.localeCompare(b)), usual, sources };
}

// The nodes and shared AI Nodes reached now that offer this member models, with them, for Workspace settings > AI.
export async function aiNodeOffers(workspaceId: string): Promise<{ name: string; models: string[]; search: boolean; pages: boolean }[]> {
  return Promise.all([...nodeEndpoints(workspaceId), ...sharedEndpoints(workspaceId)].map(async (e) => {
    const [models, offers] = await Promise.all([modelsOf(e), webOffersOf(e)]);
    return { name: e.source.label, models, ...offers };
  }));
}

// Text cut to a length can end in half an emoji, and llama.cpp refuses a request with one.
const wellFormed = (text: string) => text.replace(/\p{Surrogate}/gu, "\uFFFD");

export async function aiComplete(target: AiTarget, given: LlmMessage[], options: LlmOptions = {}): Promise<LlmReply> {
  const { endpoint, model } = await resolve(target);
  const messages = given.map((m) => withText(m, wellFormed));
  if (endpoint.node) {
    const { schema, maxTokens, temperature, think, signal } = options;
    const { reply } = await askNode(endpoint.node, { kind: "chat", model, messages, schema, maxTokens, temperature, think }, signal);
    if (!reply) throw new Error("The node sent no answer.");
    return reply;
  }
  if (endpoint.source.kind === "anthropic") return claudeComplete(endpoint.apiKey, model, messages, options);
  return llmComplete(server(endpoint, model), messages, options);
}

export async function aiJson<T>(target: AiTarget, messages: LlmMessage[], schema: Record<string, unknown>,
  options: Omit<LlmOptions, "schema"> = {}): Promise<{ value: T; reply: LlmReply }> {
  const reply = await aiComplete(target, messages, { ...options, schema });
  return { value: jsonOf<T>(reply), reply };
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

// Image models (docs/ai.md, Image models): AI Nodes and nodes offer them; other servers list none.
const imageLists = new Map<string, { at: number; models: Promise<(ImageModelInfo & { busy?: number })[]> }>();
// Images this device has waiting at each source.
const sentImages = new Map<string, number>();
const endpointKey = (e: Endpoint) => (e.node ? nodeKey(e.node) : `${e.source.kind}|${e.source.url}|${e.apiKey ?? ""}`);

function imageListOf(e: Endpoint): Promise<(ImageModelInfo & { busy?: number })[]> {
  if (!e.node && e.source.kind === "anthropic") return Promise.resolve([]);
  const key = endpointKey(e);
  const cached = imageLists.get(key);
  if (cached && Date.now() - cached.at < (e.node ? nodeListTtlMs : listTtlMs)) return cached.models;
  const models = e.node ? e.node.link.aiModels(e.node.peer).then((reply: AiModelsReply) => reply.images ?? [])
    : imageModels({ baseUrl: e.source.url, apiKey: e.apiKey ?? undefined });
  models.catch(() => imageLists.delete(key));
  imageLists.set(key, { at: Date.now(), models });
  return models;
}

// The image models and LoRAs this member can use now, for pickers.
export async function aiImageModels(workspaceId?: string): Promise<ImageModelInfo[]> {
  const all = await endpoints(workspaceId, "image");
  const lists = await Promise.all(all.map((e) => imageListOf(e).catch(() => [])));
  const names = modelSources(all, lists.map((list) => list.map((m) => m.id)));
  const seen = new Map<string, ImageModelInfo>();
  for (const { busy: _, ...m } of lists.flat()) if (!seen.has(m.id)) seen.set(m.id, { ...m, sources: [...names.get(m.id)!] });
  return [...seen.values()];
}

// Gives an image model a new picture on each of this member's AI Nodes that has it (nodes don't pass this on).
export async function aiSetImagePicture(workspaceId: string | undefined, model: string, picture: string): Promise<void> {
  let set = false;
  for (const e of await endpoints(workspaceId, "image")) {
    if (e.node || !(await imageListOf(e).catch(() => [])).some((m) => m.id === model)) continue;
    await setImagePicture({ baseUrl: e.source.url, apiKey: e.apiKey ?? undefined }, model, picture);
    imageLists.delete(endpointKey(e));
    set = true;
  }
  if (!set) throw new ShownError(`${model} is on no AI Node of yours: only their owner can change its picture.`);
}

// The source that offers every model in `wanted`, with the fewest images waiting; `run` asks it.
async function atImageSource<T>(workspaceId: string | undefined, wanted: (list: ImageModelInfo[]) => boolean, model: string,
  run: (endpoint: Endpoint) => Promise<T>, missing: string): Promise<T> {
  const all = await endpoints(workspaceId, "image");
  const lists = await Promise.all(all.map((e) => imageListOf(e).catch(() => [])));
  const candidates = all.map((_, i) => (wanted(lists[i]) ? i : -1)).filter((i) => i >= 0);
  if (!candidates.length) throw new AiUnavailable(missing);
  const load = (i: number) => (lists[i].find((m) => m.id === model)?.busy ?? 0) + (sentImages.get(endpointKey(all[i])) ?? 0);
  const endpoint = all[candidates.reduce((a, b) => (load(b) < load(a) ? b : a))];
  const key = endpointKey(endpoint);
  sentImages.set(key, (sentImages.get(key) ?? 0) + 1);
  try {
    return await run(endpoint);
  } finally {
    sentImages.set(key, (sentImages.get(key) ?? 1) - 1);
  }
}

// Makes images with the picked checkpoint, else the Images role's, else the first one offered; at the source that
// has it and every LoRA asked for, with the fewest images waiting. Gives PNG data URLs.
export async function aiImage(target: AiTarget, request: Omit<ImageGenRequest, "model">, signal?: AbortSignal, onProgress?: OnImageProgress): Promise<string[]> {
  const loras = (request.loras ?? []).map((l) => l.model);
  const picked = target.model?.trim() || await roleModel(target.role ?? "image", target.workspaceId)
    || (await aiImageModels(target.workspaceId)).find((m) => m.kind === "checkpoint")?.id;
  if (!picked) throw new AiUnavailable("No image model is offered. Download one on an AI Node (Settings > AI).");
  const offers = (list: ImageModelInfo[]) => list.some((m) => m.id === picked && m.kind === "checkpoint")
    && loras.every((l) => list.some((m) => m.id === l && m.kind === "lora"));
  return atImageSource(target.workspaceId, offers, picked, async (endpoint) => {
    if (endpoint.node) return (await askNode(endpoint.node, { kind: "image", request: { ...request, model: picked } }, signal, onProgress)).images ?? [];
    return imageGenerate({ baseUrl: endpoint.source.url, apiKey: endpoint.apiKey ?? undefined }, { ...request, model: picked }, signal, onProgress);
  }, loras.length ? `No AI source offers ${picked} with those LoRAs.` : `No AI source offers ${picked}.`);
}

// Video and audio models (docs/ai.md), wherever they are offered. Lists are asked for each time, as a picker opens.
type FromServer<T> = (server: ImageServer) => Promise<T[]>;
type FromNode<T> = (reply: AiModelsReply) => (T & { busy?: number })[];

async function mediaLists<T extends { id: string }>(kind: AiKind, workspaceId: string | undefined, list: FromServer<T>, fromNode?: FromNode<T>) {
  const all = (await endpoints(workspaceId, kind)).filter((e) => (e.node ? !!fromNode : e.source.kind !== "anthropic"));
  return Promise.all(all.map(async (endpoint) => {
    const models: Promise<(T & { busy?: number })[]> = endpoint.node ? endpoint.node.link.aiModels(endpoint.node.peer).then(fromNode!) : list(serverOf(endpoint));
    return { endpoint, models: await models.catch((): (T & { busy?: number })[] => []) };
  }));
}

const serverOf = (e: Endpoint): ImageServer => ({ baseUrl: e.source.url, apiKey: e.apiKey ?? undefined });

async function mediaModels<T extends { id: string }>(kind: AiKind, workspaceId: string | undefined, list: FromServer<T>, fromNode?: FromNode<T>): Promise<(T & { sources: string[] })[]> {
  const lists = await mediaLists(kind, workspaceId, list, fromNode);
  const names = modelSources(lists.map((l) => l.endpoint), lists.map((l) => l.models.map((m) => m.id)));
  const seen = new Map<string, T & { sources: string[] }>();
  for (const m of lists.flatMap((l) => l.models)) if (!seen.has(m.id)) seen.set(m.id, { ...m, sources: [...names.get(m.id)!] });
  return [...seen.values()];
}

// Runs `make` at the source with the model that has the least waiting.
async function atMediaSource<T extends { id: string }, R>(kind: AiKind, workspaceId: string | undefined, list: FromServer<T>, model: string,
  make: (endpoint: Endpoint) => Promise<R>, fromNode?: FromNode<T>): Promise<R> {
  const offering = (await mediaLists(kind, workspaceId, list, fromNode)).filter((l) => l.models.some((m) => m.id === model));
  if (!offering.length) throw new AiUnavailable(`No AI source offers ${model}.`);
  const waiting = (l: (typeof offering)[number]) => (l.models.find((m) => m.id === model)?.busy ?? 0) + (sentImages.get(endpointKey(l.endpoint)) ?? 0);
  const { endpoint } = offering.reduce((a, b) => (waiting(b) < waiting(a) ? b : a));
  const key = endpointKey(endpoint);
  sentImages.set(key, (sentImages.get(key) ?? 0) + 1);
  try {
    return await make(endpoint);
  } finally {
    sentImages.set(key, (sentImages.get(key) ?? 1) - 1);
  }
}

const sent = async (blob: Blob) => ({ mime_type: blob.type, b64_json: await base64Of(blob) });
const madeFiles = (files: SentFile[] | undefined) => {
  if (!files?.length) throw new Error("The AI Node sent nothing back.");
  return files.map((file) => ({ name: file.name ?? "", blob: blobOf(file) }));
};

const nodeVideos: FromNode<VideoModelInfo> = (reply) => reply.videos ?? [];
const nodeAudio: FromNode<AudioModelInfo> = (reply) => reply.audio ?? [];

export const aiVideoModels = (workspaceId?: string): Promise<VideoModelInfo[]> => mediaModels("image", workspaceId, videoModels, nodeVideos);
export const aiVideo = (target: { workspaceId?: string }, request: VideoGenRequest, signal?: AbortSignal, onProgress?: OnImageProgress): Promise<Blob> =>
  atMediaSource("image", target.workspaceId, videoModels, request.model, async (e) => {
    if (!e.node) return videoGenerate(serverOf(e), request, signal, onProgress);
    const { video, ...rest } = request;
    return madeFiles((await askNode(e.node, { kind: "video", request: { ...rest, ...(video ? { video: await sent(video) } : {}) } }, signal, onProgress)).files)[0].blob;
  }, nodeVideos);

export const aiAudioModels = (workspaceId?: string): Promise<AudioModelInfo[]> => mediaModels("audio", workspaceId, audioModels, nodeAudio);
export const aiAudio = (target: { workspaceId?: string }, request: AudioGenRequest, signal?: AbortSignal, onProgress?: OnImageProgress): Promise<MadeAudio[]> =>
  atMediaSource("audio", target.workspaceId, request.savedVoice ? modelsBeside(request.savedVoice) : audioModels, request.model, async (e) => {
    if (!e.node) return audioGenerate(serverOf(e), request, signal, onProgress);
    const { audio, ...rest } = request;
    return madeFiles((await askNode(e.node, { kind: "audio", request: { ...rest, ...(audio ? { audio: await sent(audio) } : {}) } }, signal, onProgress)).files);
  }, request.savedVoice ? undefined : nodeAudio);

// The models of an AI Node that has the voice: voices stay on the one they were added to, and with its owner.
const modelsBeside = (voice: string) => async (server: ImageServer) => ((await audioVoices(server)).some((v) => v.id === voice) ? audioModels(server) : []);
export const aiAudioVoices = (workspaceId?: string): Promise<SavedVoice[]> => mediaModels("audio", workspaceId, audioVoices);
// Added where `model`, which speaks in it, is offered.
export const aiAddAudioVoice = (workspaceId: string | undefined, model: string, voice: NewVoice): Promise<SavedVoice> =>
  atMediaSource("audio", workspaceId, audioModels, model, (e) => addAudioVoice(serverOf(e), voice));
export const aiRemoveAudioVoice = async (workspaceId: string | undefined, id: string): Promise<void> =>
  void await atMediaSource("audio", workspaceId, audioVoices, id, (e) => removeAudioVoice(serverOf(e), id));

// An AI Node of this member's that offers Segment Anything (nodes don't pass it on), or null.
export async function aiSegmentServer(workspaceId?: string): Promise<ImageServer | null> {
  for (const e of await endpoints(workspaceId, "image")) {
    if (e.node) continue;
    if ((await imageListOf(e).catch(() => [])).some((m) => m.kind === "segmenter"))
      return { baseUrl: e.source.url, apiKey: e.apiKey ?? undefined };
  }
  return null;
}

// Makes a picture (a data URL) larger with an upscaler, the first offered when none is named. Gives a PNG data URL.
export async function aiUpscale(target: AiTarget, request: { image: string; model?: string }, signal?: AbortSignal, onProgress?: OnImageProgress): Promise<string> {
  const picked = request.model?.trim() || (await aiImageModels(target.workspaceId)).find((m) => m.kind === "upscaler")?.id;
  if (!picked) throw new AiUnavailable("No upscaler is offered. Install stable-diffusion.cpp on an AI Node (Settings > AI).");
  const offers = (list: ImageModelInfo[]) => list.some((m) => m.id === picked && m.kind === "upscaler");
  return atImageSource(target.workspaceId, offers, picked, async (endpoint) => {
    if (endpoint.node) {
      const [image] = (await askNode(endpoint.node, { kind: "upscale", request: { image: request.image, model: picked } }, signal, onProgress)).images ?? [];
      if (!image) throw new Error("The upscaler gave no picture.");
      return image;
    }
    return imageUpscale({ baseUrl: endpoint.source.url, apiKey: endpoint.apiKey ?? undefined }, { image: request.image, model: picked }, signal, onProgress);
  }, `No AI source offers ${picked}.`);
}

// Web search (docs/ai.md, Web search): AI Nodes with it on, this device's own before shared ones and nodes. Which kinds
// of AI are on doesn't matter to it: no model is asked.
export interface SearchSource {
  name: string;
  search(query: SearchQuery, signal?: AbortSignal): Promise<SearchReply>;
  read(url: string, signal?: AbortSignal): Promise<WebPageText>;
}

type Offers = { search: boolean; pages: boolean };
const offersKept = new Map<string, { at: number; offers: Promise<Offers> }>();
const offersTtlMs = 15_000;
const nothing: Offers = { search: false, pages: false };

// `anew`: as it is now, rather than what it said a moment ago.
function webOffersOf(e: Endpoint, anew = false): Promise<Offers> {
  if (!e.node && !e.source.aiNode) return Promise.resolve(nothing);
  const key = endpointKey(e);
  const cached = offersKept.get(key);
  if (!anew && cached && Date.now() - cached.at < offersTtlMs) return cached.offers;
  const asked: Promise<{ search?: boolean; pages?: boolean }> = e.node ? e.node.link.aiModels(e.node.peer) : webOffers({ baseUrl: e.source.url, apiKey: e.apiKey ?? undefined });
  const offers = asked.then(({ search, pages }) => ({ search: search === true, pages: pages === true }), () => nothing);
  offersKept.set(key, { at: Date.now(), offers });
  return offers;
}

async function webSources(does: keyof Offers, workspaceId?: string): Promise<Endpoint[]> {
  if (!aiEnabled()) return [];
  const all = (await allEndpoints(workspaceId)).toSorted((a, b) => Number(!!a.node) - Number(!!b.node));
  const offers = await Promise.all(all.map((e) => webOffersOf(e)));
  return all.filter((_, i) => offers[i][does]);
}

export async function aiSearchSources(workspaceId?: string): Promise<SearchSource[]> {
  return (await webSources("search", workspaceId)).map((e): SearchSource => {
    const { node } = e;
    if (node) {
      return {
        name: sourceName(e),
        search: async (query, signal) => readSearchReply((await askNode(node, { kind: "search", query }, signal)).found),
        read: async (url, signal) => readWebPage((await askNode(node, { kind: "read", url }, signal)).page),
      };
    }
    const at = { baseUrl: e.source.url, apiKey: e.apiKey ?? undefined };
    return { name: sourceName(e), search: (query, signal) => serverSearch(at, query, signal), read: (url, signal) => serverRead(at, url, signal) };
  });
}

// Whether the AI Node on this computer, when this app uses it, searches the web.
export async function aiNodeSearchesHere(): Promise<boolean> {
  const here = aiEnabled() ? await localAiNode() : null;
  const used = here && (await allEndpoints()).find((e) => sameServer(e.source.url, here.url));
  return !!used && (await webOffersOf(used, true)).search;
}

// AI Nodes that open web pages for this member (docs/ai.md, Web pages), in the same order.
export interface PageSource { name: string; ask(ask: PageAsk, signal?: AbortSignal): Promise<PageAnswer> }

const pageAnswerMs = pageWaitMs + 10_000;

export async function aiPageSources(workspaceId?: string): Promise<PageSource[]> {
  return (await webSources("pages", workspaceId)).map((e): PageSource => {
    const { node } = e;
    const at = { baseUrl: e.source.url, apiKey: e.apiKey ?? undefined };
    return {
      name: sourceName(e),
      ask: async (ask, signal) => {
        if (!node) return serverPage(at, ask, false, signal);
        const late = AbortSignal.timeout(pageAnswerMs);
        return readPageAnswer((await askNode(node, { kind: "page", ask }, signal ? AbortSignal.any([signal, late]) : late)).shown);
      },
    };
  });
}
