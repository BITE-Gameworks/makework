// The one AI provider every plugin uses (docs/ai.md). A plugin names a model, or a role for when nobody picked one;
// this finds the sources that offer it (this device's own, the workspace's shared servers and the nodes that offer
// AI) and sends the request to the one that has it with the least waiting. Plugins never name a server.
import {
  base, jsonOf, llmBusy, llmComplete, llmContextSize, llmEmbed, llmModels, llmSeesPictures, ollamaLoaded, onLlamaCpp, onlyRead, withText,
  type LlmCompletion, type LlmMessage, type LlmOptions, type LlmReply, type LlmServer,
} from "../llm";
import { ShownError } from "../../api/client";
import { isNearby } from "../localFetch";
import { imageGenerate, imageLayers, imageModels, imageUpscale, setImagePicture, type ImageGenRequest, type ImageModelInfo, type ImageServer, type OnImageProgress, type PictureLayers } from "../imageGen";
import { addAudioVoice, audioGenerate, audioModels, audioVoices, removeAudioVoice, type AudioGenRequest, type AudioModelInfo, type MadeAudio } from "../audioGen";
import type { NewVoice, SavedVoice } from "../savedVoice";
import { videoGenerate, videoModels, type VideoGenRequest, type VideoModelInfo } from "../videoGen";
import { base64Of, blobOf } from "../mediaJob";
import { memberAiLinkOf } from "../../p2p/memberAi";
import { nodeLinkOf, type NodeLink } from "../../p2p/nodes";
import { toolChat, type AiModelsReply, type AiRunReply, type AiRunRequest, type SentFile } from "../../p2p/nodeAi";
import { pageWaitMs, readPageAnswer, type PageAnswer, type PageAsk } from "../pageStream";
import { serverPage, serverRead, serverSearch, webOffers } from "../searchServer";
import { readSearchReply, readWebPage, type SearchQuery, type SearchReply, type WebPageText } from "../searchResults";
import { aiNodeApi, localAiNode, sameServer } from "./aiNode";
import { claudeBusy, claudeComplete, claudeModels, defaultClaudeModel } from "./anthropic";
import { member, memberLoaded } from "../members";
import { workspaceList } from "../workspaces";
import { aiChoice, aiEnabled, aiOn, ownRolePlace, ownRoles, ownSources, sourceKey, workspaceAi, isEmbeddingModel, usualChatModel, type AiKind, type AiRole, type AiSource } from "./settings";

export * from "./settings";

// What a request is for: a picked model, else the role's model. Without a workspace only this device's own AI is used.
// `place`: the source the model was picked at (AiModelEntry), which answers while it offers it.
export interface AiTarget { workspaceId?: string; model?: string; place?: string; role?: AiRole }

// What answers over the mesh: a workspace's node, or a member's device sharing its AI Node.
type AiLink = Pick<NodeLink, "aiModels" | "aiRun" | "aiStop" | "aiProgress" | "nodeName">;
type NodeRef = { link: AiLink; peer: string; user: number };
// `place` names the source for good, also for picks kept in settings: "own:<source>", or "<workspace>/<what>:<id>".
interface Endpoint { source: AiSource; scope: "own" | "workspace"; apiKey: string | null; place: string; node?: NodeRef }

export class AiUnavailable extends Error {}

// The nodes of a workspace reached now, as sources. Those that offer nothing (or nothing to this member) list no models.
function nodeEndpoints(workspaceId: string): Endpoint[] {
  const link = nodeLinkOf(workspaceId);
  if (!link) return [];
  return [...link.onlineNodes()].map(([user, peer]) => ({
    source: { id: `node:${user}`, label: link.nodeName(user), kind: "openai", url: "" },
    scope: "workspace", apiKey: null, place: `${workspaceId}/node:${user}`, node: { link, peer, user },
  }));
}

// The AI Nodes members share in the workspace now. One of this account's own devices counts as a member's too.
function sharedEndpoints(workspaceId: string): Endpoint[] {
  const link = memberAiLinkOf(workspaceId);
  return (link?.usable() ?? []).map(({ peer, user, names }) => ({
    source: { id: `member:${peer}`, label: names.join(", "), kind: "openai", url: "" },
    scope: "workspace", apiKey: null, place: `${workspaceId}/member:${user}`, node: { link: link!, peer, user },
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

const ownEndpoints = () => Promise.all(ownSources().map(async (source): Promise<Endpoint> =>
  ({ source, scope: "own", apiKey: await sourceKey(source.id), place: `own:${source.id}` })));

async function workspaceEndpoints(workspaceId: string): Promise<Endpoint[]> {
  const servers = (await workspaceAi(workspaceId)).sources.filter((s) => s.url);
  return [
    ...servers.map((source): Endpoint => ({ source, scope: "workspace", apiKey: null, place: `${workspaceId}/server:${source.id}` })),
    ...nodeEndpoints(workspaceId),
    ...sharedEndpoints(workspaceId),
  ];
}

async function allEndpoints(workspaceId?: string): Promise<Endpoint[]> {
  if (!workspaceId) return ownEndpoints();
  const choice = aiChoice(workspaceId);
  const shared = choice === "own" ? [] : await workspaceEndpoints(workspaceId);
  return choice === "workspace" ? shared : [...shared, ...await ownEndpoints()];
}

// Every source this device reaches: its own, then each workspace's, whatever that workspace's work may use.
async function everyEndpoint(): Promise<{ endpoint: Endpoint; workspace?: { id: string; name: string } }[]> {
  const shared = await Promise.all(workspaceList().map(async ({ id, info }) =>
    (await workspaceEndpoints(id)).map((endpoint) => ({ endpoint, workspace: { id, name: info.name } }))));
  return [...(await ownEndpoints()).map((endpoint) => ({ endpoint })), ...shared.flat()];
}

// The roles a role's work goes to when it has no model of its own.
function fallbackRoles(role: AiRole): AiRole[] {
  if (role === "embed" || role === "image") return [];
  return role === "small" ? ["fast", "smart"] : ["smart"];
}

// A model wanted for a request, and the source it was picked at. `expected`: that source is one the request may use, so
// it is an error when nothing offers the model. One picked elsewhere (at another workspace's server, say) is passed over.
interface Wanted { model: string; place?: string; expected: boolean }

function placeUsedIn(place: string | undefined, workspaceId?: string): boolean {
  const choice = workspaceId ? aiChoice(workspaceId) : "own";
  if (!place || place.startsWith("own:")) return choice !== "workspace";
  return choice !== "own" && place.startsWith(`${workspaceId}/`);
}

// What this device picked for each role, then what the workspace did.
async function wantedFor(roles: AiRole[], workspaceId?: string): Promise<Wanted[]> {
  const shared = workspaceId && aiChoice(workspaceId) !== "own" ? (await workspaceAi(workspaceId)).roles : {};
  return roles.flatMap((role) => {
    const own = ownRoles()[role]?.trim(), theirs = shared[role]?.trim(), place = ownRolePlace(role);
    return [
      ...(own ? [{ model: own, place, expected: placeUsedIn(place, workspaceId) }] : []),
      ...(theirs ? [{ model: theirs, expected: true }] : []),
    ];
  });
}

const rolesTried = (role: AiRole | undefined): AiRole[] => (role ? [role, ...fallbackRoles(role)] : ["smart"]);

// The sources that offer a model: only the one it was picked at, while that one does.
function offering(all: Endpoint[], lists: string[][], { model, place }: Pick<Wanted, "model" | "place">): Endpoint[] {
  const found = all.filter((_, i) => lists[i].includes(model));
  const there = found.filter((e) => e.place === place);
  return there.length ? there : found;
}

const imageModelsOf = async (e: Endpoint) => (await imageListOf(e).catch(() => [])).filter((m) => m.kind === "checkpoint").map((m) => m.id);

// The model that roles' work goes to: the first one offered, else the first that should be.
async function firstWanted(roles: AiRole[], workspaceId?: string): Promise<Wanted | undefined> {
  const wanted = await wantedFor(roles, workspaceId);
  if (!wanted.length) return undefined;
  const all = await allEndpoints(workspaceId);
  const lists = await Promise.all(all.map(roles[0] === "image" ? imageModelsOf : modelsOf));
  return wanted.find((w) => offering(all, lists, w).length) ?? wanted.find((w) => w.expected);
}

// Whether a role has a model of its own, not one it falls back to.
export const aiRoleSet = async (role: AiRole, workspaceId?: string): Promise<boolean> => !!await firstWanted([role], workspaceId);

export const roleModel = async (role: AiRole | undefined, workspaceId?: string): Promise<string> =>
  (await firstWanted(rolesTried(role), workspaceId))?.model ?? "";

const server = (e: Endpoint, model?: string): LlmServer => ({ baseUrl: e.source.url, apiKey: e.apiKey ?? undefined, model });

type Listed = AiModelsReply["models"];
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
  const { workspaceId, place } = target;
  const picked = target.model?.trim();
  const wanted: Wanted[] = [
    ...(picked ? [{ model: picked, place, expected: !place || placeUsedIn(place, workspaceId) }] : []),
    ...await wantedFor(rolesTried(target.role), workspaceId),
  ];
  const lists = wanted.length ? await Promise.all(all.map(modelsOf)) : [];
  for (const each of wanted) {
    const candidates = offering(all, lists, each);
    if (candidates.length) return { endpoint: await leastBusy(candidates, each.model), model: each.model };
  }
  const missing = wanted.find((w) => w.expected)?.model;
  if (missing) {
    const answers = await Promise.all(all.map((e) => listOf(e).then(() => true, () => false)));
    if (answers.includes(false)) throw new AiUnavailable(`${missing} isn't available yet: an AI source isn't answering. It may still be starting.`);
    throw new AiUnavailable(`No AI source offers ${missing}.`);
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

function sourceName({ source }: Pick<Endpoint, "source">) {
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

// A model at one of the sources that offer it, for a picker: `from` says which source that is. The same model at two
// sources is two entries, told apart by `place`.
export interface AiModelEntry { model: string; place: string; from: string }

// The source a pick was made at (AiModelEntry `place`), named as in the lists, also while it is away. null: it was removed.
export async function aiPlaceName(place: string): Promise<string | null> {
  if (place.startsWith("own:")) {
    const source = ownSources().find((s) => place === `own:${s.id}`);
    return source ? sourceName({ source }) : null;
  }
  const workspace = workspaceList().find(({ id }) => place.startsWith(`${id}/`));
  if (!workspace) return null;
  const [, kind, id] = /^(server|node|member):(.*)$/.exec(place.slice(workspace.id.length + 1)) ?? [];
  const user = Number(id);
  const name = kind === "node" ? nodeLinkOf(workspace.id)?.nodeName(user) ?? "a node"
    : kind === "member" ? (memberLoaded(workspace.id, user) ? `${member(workspace.id, user).displayName}'s AI Node` : "a member's AI Node")
      : await workspaceAi(workspace.id).then(({ sources }) => sources.find((s) => s.id === id)).then((source) => source && sourceName({ source }));
  return name ? `${name}, in ${workspace.info.name}` : null;
}

// Pickers show what responds now, so they don't take a source's word from longer ago than this.
const pickerListMs = 10_000;
function forgetOldLists(e: Endpoint): void {
  for (const lists of [listCache, imageLists]) if (Date.now() - (lists.get(endpointKey(e))?.at ?? 0) > pickerListMs) lists.delete(endpointKey(e));
}

// Every model of this device and its workspaces, or with `workspaceId` those that workspace's work may use, given to `add`
// as each source answers. A source that doesn't is left out.
export async function aiEveryModel(kind: "text" | "image", add: (entries: AiModelEntry[]) => void, workspaceId?: string): Promise<void> {
  if (!aiOn(kind)) return;
  const sources: Awaited<ReturnType<typeof everyEndpoint>> = workspaceId ? (await allEndpoints(workspaceId)).map((endpoint) => ({ endpoint })) : await everyEndpoint();
  await Promise.all(sources.map(async ({ endpoint, workspace }) => {
    forgetOldLists(endpoint);
    const models = await (kind === "image" ? imageModelsOf : modelsOf)(endpoint);
    const unused = workspace && aiChoice(workspace.id) === "own" ? " (set to My own only)" : "";
    const from = `${sourceName(endpoint)}${workspace ? `, in ${workspace.name}${unused}` : ""}`;
    if (models.length) add(models.map((model) => ({ model, place: endpoint.place, from })));
  }));
}

// A model as other programs on this computer ask for it (core/ai/programs.ts). `id`: the model's name, with its place when
// several sources offer it. `context`: null when its source doesn't say. `old`: whoever shares it needs a newer MakeWork.
export interface ProgramModel extends AiModelEntry { id: string; context: number | null; old: boolean }

// Claude's own servers take tools in another form, so their models are left out.
async function programModels(): Promise<{ endpoint: Endpoint; from: string; listed: Listed[number] }[]> {
  if (!aiOn("text")) throw new AiUnavailable(kindOff.text);
  const lists = await Promise.all((await everyEndpoint()).filter(({ endpoint }) => endpoint.node || endpoint.source.kind !== "anthropic")
    .map(async ({ endpoint, workspace }) => (await listOf(endpoint).catch((): Listed => []))
      .filter((m) => !isEmbeddingModel(m.id) && m.tools !== false)
      .map((m) => ({ endpoint, from: `${sourceName(endpoint)}${workspace ? `, in ${workspace.name}` : ""}`, listed: m }))));
  return lists.flat();
}

export async function aiProgramModels(): Promise<ProgramModel[]> {
  const all = await programModels();
  // A member's two devices share under one place.
  const found = all.filter((a, i) => all.findIndex((b) => b.listed.id === a.listed.id && b.endpoint.place === a.endpoint.place) === i);
  return Promise.all(found.map(async ({ endpoint, from, listed }) => ({
    id: found.filter((other) => other.listed.id === listed.id).length > 1 ? `${listed.id}@${endpoint.place}` : listed.id,
    model: listed.id, place: endpoint.place, from,
    context: endpoint.node ? listed.context ?? null : await llmContextSize(server(endpoint, listed.id)),
    old: !!endpoint.node && listed.tools === undefined,
  })));
}

// Another program's chat with a model by its `id`: `server` is where the program's request can go on to as it is; else
// `completion` is the answer, asked for over the workspace.
export async function aiProgramChat(id: string, body: unknown, signal: AbortSignal): Promise<{ server: { url: string; key: string | null; model: string } } | { completion: LlmCompletion }> {
  const all = await programModels();
  const exact = all.filter(({ endpoint, listed }) => id === listed.id || id === `${listed.id}@${endpoint.place}`);
  // Its place is away: another source with the same model.
  const found = exact.length ? exact : all.filter(({ listed }) => id.startsWith(`${listed.id}@`));
  if (!found.length) throw new AiUnavailable(`No AI source offers ${id} now.`);
  const able = found.filter(({ endpoint, listed }) => !endpoint.node || listed.tools);
  if (!able.length) throw new ShownError(`${found[0].from}, needs a newer MakeWork before other programs can use its models.`);
  const model = able[0].listed.id;
  const endpoint = await leastBusy(able.map((each) => each.endpoint), model);
  if (!endpoint.node) return { server: { url: base(server(endpoint)), key: endpoint.apiKey, model } };
  const chat = toolChat(body);
  if (typeof chat === "string") throw new ShownError(chat);
  const { completion } = await askNode(endpoint.node, { kind: "tools", model, chat }, signal);
  if (!completion) throw new Error("The node sent no answer.");
  return { completion };
}

// What each workspace picked for its roles, with the role a missing one falls back to counted as picked.
export async function aiWorkspaceRoles(): Promise<{ name: string; model: (role: AiRole) => string }[]> {
  return Promise.all(workspaceList().map(async ({ id, info }) => {
    const roles = aiChoice(id) === "own" ? {} : (await workspaceAi(id)).roles;
    return { name: info.name, model: (role: AiRole) => rolesTried(role).map((r) => roles[r]?.trim()).find(Boolean) ?? "" };
  }));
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

// The nodes' models that llama.cpp runs, going by their last answer.
const nodeModelsOnLlamaCpp = new Set<string>();

async function completeAt({ endpoint, model }: Resolved, given: LlmMessage[], options: LlmOptions): Promise<LlmReply> {
  const messages = given.map((m) => withText(m, wellFormed));
  if (endpoint.node) {
    const { schema, maxTokens, temperature, think, signal } = options;
    const { reply } = await askNode(endpoint.node, { kind: "chat", model, messages, schema, maxTokens, temperature, think }, signal);
    if (!reply) throw new Error("The node sent no answer.");
    // It may offer the model from several sources, or from another one than before.
    nodeModelsOnLlamaCpp[reply.heldTokens === undefined ? "delete" : "add"](`${nodeKey(endpoint.node)}|${model}`);
    return reply;
  }
  if (endpoint.source.kind === "anthropic") return claudeComplete(endpoint.apiKey, model, messages, options);
  return llmComplete(server(endpoint, model), messages, options);
}

export const aiComplete = async (target: AiTarget, messages: LlmMessage[], options: LlmOptions = {}): Promise<LlmReply> =>
  completeAt(await resolve(target), messages, options);

// `loaded`: its source says that the model is in memory now. `keptMs`: how long it stays there without requests; null when
// it isn't let go of, the source doesn't say, or others look after it.
interface Reading { loaded: boolean; keptMs: number | null }
const notKept: Reading = { loaded: false, keptMs: null };
// Ollama has these answered by its own service, which people pay for.
const ollamaCloudModel = /[-:]cloud$/;
const ollamaKeepsMs = 5 * 60_000;
const statusWaitMs = 5000;

// Whether a source may be sent a request only to have it read: where nobody pays for each one.
async function readingAt({ endpoint, model }: Resolved): Promise<Reading | null> {
  const { source, scope, node, apiKey } = endpoint;
  // A node doesn't say what runs its models until one has answered.
  if (node) return nodeModelsOnLlamaCpp.has(`${nodeKey(node)}|${model}`) ? notKept : null;
  if (source.kind === "anthropic" || ollamaCloudModel.test(model)) return null;
  if (source.aiNode) {
    const { idleMinutes, models } = await aiNodeApi(source).status(AbortSignal.timeout(statusWaitMs));
    const found = models.find((m) => m.id === model);
    // Without one it passes the model on to another server on its computer.
    return found ? { loaded: found.state === "ready" || found.state === "loading", keptMs: idleMinutes ? idleMinutes * 60_000 : null } : notKept;
  }
  const at = server(endpoint, model);
  if (await onLlamaCpp(at)) return notKept;
  // Ollama, LM Studio and the like. One that wants a key may pass requests on to a service that charges for them.
  if (scope !== "own" || apiKey || !isNearby(source.url)) return null;
  const inOllama = await ollamaLoaded(at);
  return inOllama ? { loaded: inOllama.includes(model.includes(":") ? model : `${model}:latest`), keptMs: ollamaKeepsMs } : notKept;
}

// `ifLoaded`: only when its source says that the model is loaded already. `onStart`: it is sent now.
export interface ReadAheadOptions { ifLoaded?: boolean; signal?: AbortSignal; onStart?: () => void }
// `keptMs`: asked again within this time the model stays loaded; null: that isn't needed, or not this device's to do.
export interface ReadAhead { reply: LlmReply; keptMs: number | null }

// Makes a model read `messages` before an answer is needed: a request that begins the same way is answered sooner then, as
// only what is new in it is read. null when nothing was sent (readingAt, `ifLoaded`).
export async function aiReadAhead(target: AiTarget, messages: LlmMessage[], { ifLoaded, signal, onStart }: ReadAheadOptions = {}): Promise<ReadAhead | null> {
  const found = await resolve(target);
  const reading = await readingAt(found);
  if (!reading || (ifLoaded && !reading.loaded)) return null;
  onStart?.();
  return { reply: await completeAt(found, messages, { maxTokens: onlyRead, signal }), keptMs: reading.keptMs };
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

// The same in parts, for a view that shows them. `shared`: the source is the workspace's.
export async function aiAnswerer(target: AiTarget): Promise<{ model: string; source: string; shared: boolean }> {
  const { endpoint, model } = await resolve(target);
  return { model, source: sourceName(endpoint), shared: endpoint.scope === "workspace" };
}

// Whether the model a target goes to is being loaded now; null when its source doesn't say (only this device's AI Nodes do).
export async function aiLoading(target: AiTarget): Promise<boolean | null> {
  const { endpoint, model } = await resolve(target);
  if (endpoint.node || !endpoint.source.aiNode) return null;
  const found = (await aiNodeApi(endpoint.source).status()).models.find((m) => m.id === model);
  return found ? found.state === "loading" : null;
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
  run: (endpoint: Endpoint) => Promise<T>, missing: string, place?: string): Promise<T> {
  const all = await endpoints(workspaceId, "image");
  const lists = await Promise.all(all.map((e) => imageListOf(e).catch(() => [])));
  const found = all.map((_, i) => (wanted(lists[i]) ? i : -1)).filter((i) => i >= 0);
  const there = found.filter((i) => all[i].place === place);
  const candidates = there.length ? there : found;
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
  const given = target.model?.trim();
  const wanted = given ? { model: given, place: target.place } : await firstWanted(rolesTried(target.role ?? "image"), target.workspaceId);
  const picked = wanted?.model || (await aiImageModels(target.workspaceId)).find((m) => m.kind === "checkpoint")?.id;
  if (!picked) throw new AiUnavailable("No image model is offered. Download one on an AI Node (Settings > AI).");
  const offers = (list: ImageModelInfo[]) => list.some((m) => m.id === picked && m.kind === "checkpoint")
    && loras.every((l) => list.some((m) => m.id === l && m.kind === "lora"));
  return atImageSource(target.workspaceId, offers, picked, async (endpoint) => {
    if (endpoint.node) return (await askNode(endpoint.node, { kind: "image", request: { ...request, model: picked } }, signal, onProgress)).images ?? [];
    return imageGenerate({ baseUrl: endpoint.source.url, apiKey: endpoint.apiKey ?? undefined }, { ...request, model: picked }, signal, onProgress);
  }, loras.length ? `No AI source offers ${picked} with those LoRAs.` : `No AI source offers ${picked}.`, wanted?.place);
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

// Takes a drawn character (a data URL) apart into layers with See-through (docs/ai.md, Layers).
export async function aiLayers(target: AiTarget, request: { image: string; seed?: number }, signal?: AbortSignal, onProgress?: OnImageProgress): Promise<PictureLayers> {
  const picked = (await aiImageModels(target.workspaceId)).find((m) => m.kind === "layers")?.id;
  if (!picked) throw new AiUnavailable("Nothing here takes pictures apart. Install See-through on an AI Node (Settings > AI).");
  const offers = (list: ImageModelInfo[]) => list.some((m) => m.id === picked && m.kind === "layers");
  return atImageSource(target.workspaceId, offers, picked, async (endpoint) => {
    if (!endpoint.node) return imageLayers({ baseUrl: endpoint.source.url, apiKey: endpoint.apiKey ?? undefined }, { ...request, model: picked }, signal, onProgress);
    const { layers } = await askNode(endpoint.node, { kind: "layers", request: { ...request, model: picked } }, signal, onProgress);
    if (!layers?.layers?.length) throw new Error("The picture gave no layers.");
    return layers;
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
