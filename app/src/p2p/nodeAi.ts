// AI that a workspace's nodes offer its members (docs/ai.md): the node holds the keys and servers, members ask it for a
// model's answer over the mesh. The node's side is node/ai.ts; a member's is core/ai.
import type { LlmMessage, LlmReply } from "../core/llm";

export const aiChannels = { models: "ai-models", run: "ai-run", stop: "ai-stop" } as const;

// `busy`: requests the node has running or waiting for that model, for spreading the work. `vision` and `context`:
// whether it takes pictures and its context size, when the node knows.
export type AiModelsReply = { models: { id: string; busy: number; vision?: boolean; context?: number | null }[] };
// `id`: the asker's name for the request, for stopping it (`ai-stop`).
export type AiRunRequest = { id?: string } & (
  | { kind: "chat"; model: string; messages: LlmMessage[]; schema?: Record<string, unknown>; maxTokens?: number; temperature?: number }
  | { kind: "embed"; model: string; texts: string[] });
export type AiStopRequest = { id: string };
export type AiRunReply = { ok: true; reply?: LlmReply; vectors?: number[][] } | { ok: false; error: string };

export const aiModelsTimeoutMs = 5_000;
export const aiStopTimeoutMs = 5_000;
// A long answer from a slow model can take minutes.
export const aiRunTimeoutMs = 10 * 60_000;
export const aiRequestMaxChars = 8 * 1024 * 1024;
const maxMessages = 400;
const maxTexts = 256;

// A request as it arrives from a peer, or why it can't be taken.
export function checkAiRequest(request: unknown): AiRunRequest | string {
  const r = request as Partial<AiRunRequest> | null;
  if (!r || typeof r.model !== "string" || !r.model.trim()) return "Name a model.";
  if (JSON.stringify(r).length > aiRequestMaxChars) return "The request is too large.";
  if (r.id !== undefined && (typeof r.id !== "string" || r.id.length > 64)) return "The request's id is not valid.";
  if (r.kind === "chat") {
    const messages = (r as { messages?: unknown }).messages;
    if (!Array.isArray(messages) || !messages.length || messages.length > maxMessages) return "The request has no messages, or too many.";
    if (!messages.every((m) => m && ["system", "user", "assistant"].includes(m.role) && (typeof m.content === "string" || Array.isArray(m.content))))
      return "A message is not valid.";
    return r as AiRunRequest;
  }
  if (r.kind === "embed") {
    const texts = (r as { texts?: unknown }).texts;
    if (!Array.isArray(texts) || !texts.length || texts.length > maxTexts || !texts.every((t) => typeof t === "string")) return "The texts are not valid.";
    return r as AiRunRequest;
  }
  return "Unknown kind of request.";
}
