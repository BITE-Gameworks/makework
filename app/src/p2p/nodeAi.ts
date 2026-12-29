// AI that a workspace's nodes offer its members (docs/ai.md): the node holds the keys and servers, members ask it for a
// model's answer over the mesh. The node's side is node/ai.ts; a member's is core/ai.
import type { ImageGenRequest, ImageModelInfo, ImageLayersRequest, ImageProgress, ImageUpscaleRequest, PictureLayers } from "../core/imageGen";
import type { AudioGenRequest, AudioModelInfo } from "../core/audioGen";
import type { VideoGenRequest, VideoModelInfo } from "../core/videoGen";
import type { LlmCompletion, LlmMessage, LlmReply } from "../core/llm";
import { checkPageAsk, type PageAnswer, type PageAsk } from "../core/pageStream";
import { checkSearchQuery, webAddress, type SearchQuery, type SearchReply, type WebPageText } from "../core/searchResults";

export const aiChannels = { models: "ai-models", run: "ai-run", stop: "ai-stop", progress: "ai-progress" } as const;

// `busy`: requests the node has running or waiting for that model, for spreading the work. `vision` and `context`:
// whether it takes pictures and its context size, when the node knows. `tools`: whether it takes requests of kind "tools";
// missing from a MakeWork too old to say.
// `images`: image models and LoRAs, from nodes that offer them. `search`: it searches the web and reads pages. `pages`: it
// opens web pages for the asker. `videos` and `audio`: models that make videos and sounds.
export type AiModelsReply = {
  models: { id: string; busy: number; vision?: boolean; context?: number | null; tools?: boolean }[]; images?: (ImageModelInfo & { busy: number })[]; search?: true; pages?: true;
  videos?: (VideoModelInfo & { busy: number })[]; audio?: (AudioModelInfo & { busy: number })[];
};
// What another program's chat may say, in the OpenAI form (`toolChat` keeps only these).
const toolChatFields = [
  "tools", "tool_choice", "parallel_tool_calls", "response_format", "max_tokens", "max_completion_tokens", "temperature", "top_p", "stop", "seed", "reasoning_effort",
] as const;
export type ToolChat = { messages: Record<string, unknown>[] } & Partial<Record<(typeof toolChatFields)[number], unknown>>;
// A video or sound on its way between peers, whose messages are JSON.
export type SentFile = { name?: string; mime_type: string; b64_json: string };
// `id`: the asker's name for the request, for stopping it (`ai-stop`).
export type AiRunRequest = { id?: string } & (
  | { kind: "chat"; model: string; messages: LlmMessage[]; schema?: Record<string, unknown>; maxTokens?: number; temperature?: number; think?: boolean }
  | { kind: "tools"; model: string; chat: ToolChat }
  | { kind: "embed"; model: string; texts: string[] }
  | { kind: "image"; request: ImageGenRequest }
  | { kind: "upscale"; request: ImageUpscaleRequest }
  | { kind: "layers"; request: ImageLayersRequest }
  | { kind: "video"; request: Omit<VideoGenRequest, "video"> & { video?: SentFile } }
  | { kind: "audio"; request: Omit<AudioGenRequest, "audio"> & { audio?: SentFile } }
  | { kind: "search"; query: SearchQuery }
  | { kind: "read"; url: string }
  | { kind: "page"; ask: PageAsk });
export type AiStopRequest = { id: string };
// How far the image request `id` is; null when the node doesn't know.
export type AiProgressRequest = { id: string };
export type AiProgressReply = ImageProgress | null;
export type AiRunReply = { ok: true; reply?: LlmReply; completion?: LlmCompletion; vectors?: number[][]; images?: string[]; layers?: PictureLayers; files?: SentFile[]; found?: SearchReply; page?: WebPageText; shown?: PageAnswer } | { ok: false; error: string };

// A models answer as it arrives from a peer, with only what is well formed.
export function readModelsReply(reply: unknown): AiModelsReply {
  const r = reply as Partial<AiModelsReply> | null;
  const list = <T extends { id: string }>(value: T[] | undefined) => (Array.isArray(value) ? value.filter((m) => typeof m?.id === "string") : []);
  const images = list(r?.images).filter((m) => typeof m.kind === "string").map((m) => ({ ...m, busy: Number(m.busy) || 0 }));
  const videos = list(r?.videos).filter((m) => Array.isArray(m.video?.inputs)).map((m) => ({ ...m, busy: Number(m.busy) || 0 }));
  const audio = list(r?.audio).filter((m) => Array.isArray(m.audio?.edits)).map((m) => ({ ...m, busy: Number(m.busy) || 0 }));
  return {
    models: list(r?.models).map((m) => ({
      id: m.id, busy: Number(m.busy) || 0, vision: m.vision === true, context: Number(m.context) > 0 ? Number(m.context) : null,
      ...(typeof m.tools === "boolean" ? { tools: m.tools } : {}),
    })),
    ...(images.length ? { images } : {}),
    ...(videos.length ? { videos } : {}),
    ...(audio.length ? { audio } : {}),
    ...(r?.search === true ? { search: true } : {}),
    ...(r?.pages === true ? { pages: true } : {}),
  };
}

export const aiModelsTimeoutMs = 5_000;
export const aiStopTimeoutMs = 5_000;
// A long answer from a slow model can take minutes.
const answerTimeoutMs = 10 * 60_000;
// Videos and long sounds take longer, and wait for others' before them.
const mediaTimeoutMs = 2 * 60 * 60_000;
const makesMedia = (request: { kind?: unknown }) => request.kind === "video" || request.kind === "audio";
export const aiRunTimeoutMs = (request: AiRunRequest) => (makesMedia(request) ? mediaTimeoutMs : answerTimeoutMs);
export const aiRequestMaxChars = 8 * 1024 * 1024;
// A video or sound to change comes with its request.
const mediaRequestMaxChars = 64 * 1024 * 1024;
const maxMessages = 400;
// Each tool call of an agent is two messages; `aiRequestMaxChars` keeps the whole in bounds.
const maxToolMessages = 10_000;
const maxTexts = 256;
const maxImages = 8;
const maxImageSide = 4096;

// Another program's chat with only the fields that go on, or why it can't be taken.
export function toolChat(body: unknown): ToolChat | string {
  const b = body as Record<string, unknown> | null;
  const messages = b?.messages;
  if (!Array.isArray(messages) || !messages.length || messages.length > maxToolMessages) return "The request has no messages, or too many.";
  const content = (value: unknown) => value === undefined || value === null || typeof value === "string" || Array.isArray(value);
  if (!messages.every((m) => m && ["system", "developer", "user", "assistant", "tool"].includes(m.role) && content(m.content) && (m.tool_calls === undefined || Array.isArray(m.tool_calls))))
    return "A message is not valid.";
  if (b!.tools !== undefined && !Array.isArray(b!.tools)) return "The tools are not valid.";
  return { messages, ...Object.fromEntries(toolChatFields.filter((field) => b![field] !== undefined).map((field) => [field, b![field]])) };
}

// A request as it arrives from a peer, or why it can't be taken.
export function checkAiRequest(request: unknown): AiRunRequest | string {
  const r = request as (Partial<AiRunRequest> & { model?: unknown }) | null;
  if (!r) return "Name a model.";
  if (JSON.stringify(r).length > (makesMedia(r) ? mediaRequestMaxChars : aiRequestMaxChars)) return "The request is too large.";
  if (r.id !== undefined && (typeof r.id !== "string" || r.id.length > 64)) return "The request's id is not valid.";
  if (r.kind === "image") return checkImageRequest((r as { request?: unknown }).request) ?? (r as AiRunRequest);
  if (r.kind === "upscale") {
    const u = (r as { request?: Partial<ImageUpscaleRequest> }).request;
    if (!u || typeof u.model !== "string" || !u.model.trim()) return "Name an upscaler.";
    if (typeof u.image !== "string" || !u.image.startsWith("data:image/")) return "Give the picture to upscale.";
    return r as AiRunRequest;
  }
  if (r.kind === "layers") {
    const l = (r as { request?: Partial<ImageLayersRequest> }).request;
    if (!l || typeof l.model !== "string" || !l.model.trim()) return "Name what takes the picture apart.";
    if (typeof l.image !== "string" || !l.image.startsWith("data:image/")) return "Give the picture to take apart.";
    if (l.seed !== undefined && !Number.isFinite(l.seed)) return "The seed is not valid.";
    return r as AiRunRequest;
  }
  if (r.kind === "video" || r.kind === "audio") return checkMediaRequest(r.kind, (r as { request?: unknown }).request) ?? (r as AiRunRequest);
  if (r.kind === "search") {
    const query = checkSearchQuery((r as { query?: unknown }).query);
    return typeof query === "string" ? query : { id: r.id, kind: "search", query };
  }
  if (r.kind === "read") {
    const url = webAddress((r as { url?: unknown }).url);
    return url ? { id: r.id, kind: "read", url } : "Give a web address to read.";
  }
  if (r.kind === "page") {
    const ask = checkPageAsk((r as { ask?: unknown }).ask);
    return typeof ask === "string" ? ask : { id: r.id, kind: "page", ask };
  }
  if (typeof r.model !== "string" || !r.model.trim()) return "Name a model.";
  if (r.kind === "chat") {
    const messages = (r as { messages?: unknown }).messages;
    if (!Array.isArray(messages) || !messages.length || messages.length > maxMessages) return "The request has no messages, or too many.";
    if (!messages.every((m) => m && ["system", "user", "assistant"].includes(m.role) && (typeof m.content === "string" || Array.isArray(m.content))))
      return "A message is not valid.";
    return r as AiRunRequest;
  }
  if (r.kind === "tools") {
    const chat = toolChat((r as { chat?: unknown }).chat);
    return typeof chat === "string" ? chat : { id: r.id, kind: "tools", model: r.model, chat };
  }
  if (r.kind === "embed") {
    const texts = (r as { texts?: unknown }).texts;
    if (!Array.isArray(texts) || !texts.length || texts.length > maxTexts || !texts.every((t) => typeof t === "string")) return "The texts are not valid.";
    return r as AiRunRequest;
  }
  return "Unknown kind of request.";
}

const side = (value: unknown) => typeof value === "number" && Number.isInteger(value) && value >= 64 && value <= maxImageSide;
const optional = (value: unknown, type: "number" | "string") => value === undefined || value === null || typeof value === type;

const sentFile = (value: unknown) => {
  const file = value as Partial<SentFile> | null | undefined;
  return file === undefined || (!!file && typeof file.mime_type === "string" && typeof file.b64_json === "string");
};

// The AI Node checks the values themselves.
function checkMediaRequest(kind: "video" | "audio", request: unknown): string | null {
  const r = request as (Partial<VideoGenRequest & AudioGenRequest>) | null;
  if (!r || typeof r.model !== "string" || !r.model.trim()) return "Name a model.";
  if (typeof r.prompt !== "string") return "The prompt is not text.";
  if (r.savedVoice !== undefined) return "Voices kept on a shared AI Node can only be used by its owner.";
  if (!sentFile(kind === "video" ? r.video : r.audio)) return "The file to change is not valid.";
  return null;
}

function checkImageRequest(request: unknown): string | null {
  const r = request as Partial<ImageGenRequest> | null;
  if (!r || typeof r.model !== "string" || !r.model.trim()) return "Name a model.";
  if (typeof r.prompt !== "string" || !r.prompt.trim()) return "Say what the image shows.";
  if (!side(r.width) || !side(r.height)) return "The size is not valid.";
  if (r.count !== undefined && (!Number.isInteger(r.count) || r.count < 1 || r.count > maxImages)) return "Ask for 1 to 8 images.";
  for (const key of ["seed", "steps", "cfgScale", "clipSkip", "strength"] as const) if (!optional(r[key], "number")) return `${key} is not a number.`;
  for (const key of ["negativePrompt", "sampler", "image", "mask"] as const) if (!optional(r[key], "string")) return `${key} is not text.`;
  if (r.loras !== undefined && (!Array.isArray(r.loras) || !r.loras.every((l) => l && typeof l.model === "string" && typeof l.weight === "number")))
    return "The LoRAs are not valid.";
  return null;
}

