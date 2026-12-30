// A client for a language model server: llama.cpp or any OpenAI-compatible one, reached over HTTP. Whoever uses it names
// the server; requests to one server queue per device so a small GPU is never asked twice at once.
import { forAsker } from "./imageGen";
import { ShownError } from "../api/client";
import { localFetch } from "./localFetch";
import { trimEnd } from "./text";

// `asker`: the member it is asked for, told to AI Nodes only.
export interface LlmServer { baseUrl: string; apiKey?: string; model?: string; asker?: string }
export type LlmPart = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };
export interface LlmMessage { role: "system" | "user" | "assistant"; content: string | LlmPart[] }

// Close enough in every language: tokenizers work on bytes.
export const bytesPerToken = 4;
const encoder = new TextEncoder();
// About how many tokens a model reads it as.
export const textTokens = (text: string): number => encoder.encode(text).length / bytesPerToken;

// The message with `change` done to its text; pictures stay as they are.
export const withText = (message: LlmMessage, change: (text: string) => string): LlmMessage => ({
  ...message,
  content: typeof message.content === "string" ? change(message.content)
    : message.content.map((part) => (part.type === "text" ? { ...part, text: change(part.text) } : part)),
});

export interface LlmOptions {
  // Forces the reply to be JSON matching this schema (the server's grammar option).
  schema?: Record<string, unknown>;
  maxTokens?: number;
  temperature?: number;
  // False: models that think first answer at once instead (llama.cpp and others with chat templates).
  think?: boolean;
  signal?: AbortSignal;
}
export interface LlmReply {
  text: string;
  promptTokens: number;
  // Those of `promptTokens` that llama.cpp still held from an earlier request and didn't read again. Missing where another
  // program runs the model. From a node it is always 0: the number could tell what other members asked.
  heldTokens?: number;
  // All the model wrote for it: its thinking, and a first try that had to be asked again.
  completionTokens: number;
  tokensPerSecond: number | null;
  ms: number;
  // What ended the answer early: the tokens asked for, or the model's context.
  cut?: "limit" | "context";
}

// An answer that was cut off or isn't in the form asked for. `reply`: what came, for counting its tokens.
export class UnusableAnswer extends ShownError {
  constructor(message: string, readonly reply: LlmReply) {
    super(message);
  }
}

// Where llama.cpp listens unless told otherwise.
export const localServerUrl = "http://localhost:8080";

// Without a slash or /v1 at its end.
export const base = (server: LlmServer) =>
  `${trimEnd(server.baseUrl.trim() || localServerUrl, "/").replace(/\/v1$/, "")}`;
const headers = (server: LlmServer) => ({
  "Content-Type": "application/json",
  ...(server.apiKey?.trim() ? { Authorization: `Bearer ${server.apiKey.trim()}` } : {}),
});

const queues = new Map<string, { active: number; waiting: (() => void)[] }>();
// Asked again after a minute, not for every request: a server may just have been starting, or run another model since.
const propsKeptMs = 60_000;
const knownProps = new Map<string, { at: number; about: Promise<any> }>();
const propsPath = (model?: string) => `/props${model ? `?model=${encodeURIComponent(model)}` : ""}`;

// What llama.cpp and AI Nodes say about themselves, or about the model named; null from other servers.
function props(server: LlmServer, model?: string): Promise<any> {
  const key = `${base(server)}|${model ?? ""}`;
  const known = knownProps.get(key);
  if (known && Date.now() - known.at < propsKeptMs) return known.about;
  const about = request(server, propsPath(model), {}, 5000).catch(() => null);
  knownProps.set(key, { at: Date.now(), about });
  return about;
}

// Requests the server works on at once (llama.cpp's --parallel); more wait here.
const slotCount = async (server: LlmServer): Promise<number> =>
  Math.max(1, Math.min(8, Number((await props(server))?.total_slots) || 1));

// Whether llama.cpp runs the server's model. An AI Node tells no settings of a model it passes on to another server.
export async function onLlamaCpp(server: LlmServer): Promise<boolean> {
  const about = await props(server) && await props(server, server.model?.trim());
  return !!about?.default_generation_settings;
}

// The models Ollama has in memory now; null from other servers.
export async function ollamaLoaded(server: LlmServer): Promise<string[] | null> {
  const running = await request(server, "/api/ps", {}, 5000).catch(() => null);
  return Array.isArray(running?.models) ? running.models.map((m: { name?: unknown }) => String(m?.name)) : null;
}

// A finished request hands its slot straight to the next waiting one, so a new caller arriving in between can't
// take it too and run one over the limit.
// A request stopped while it waits leaves the queue.
async function slot<T>(server: LlmServer, work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  const key = base(server);
  let queue = queues.get(key);
  if (!queue) queues.set(key, (queue = { active: 0, waiting: [] }));
  const q = queue;
  const limit = await slotCount(server);
  signal?.throwIfAborted();
  if (q.active >= limit) {
    await new Promise<void>((resolve, reject) => {
      const ready = () => {
        signal?.removeEventListener("abort", stop);
        resolve();
      };
      const stop = () => {
        q.waiting.splice(q.waiting.indexOf(ready), 1);
        reject(signal?.reason);
      };
      q.waiting.push(ready);
      signal?.addEventListener("abort", stop, { once: true });
    });
  } else q.active++;
  try {
    return await work();
  } finally {
    const next = q.waiting.shift();
    if (next) next();
    else q.active--;
  }
}

// Requests this device has running or waiting at a server, for picking the least busy one.
export function llmBusy(server: LlmServer): number {
  const queue = queues.get(base(server));
  return queue ? queue.active + queue.waiting.length : 0;
}

async function request(server: LlmServer, path: string, init: RequestInit = {}, timeoutMs?: number): Promise<any> {
  const signal = init.signal ?? (timeoutMs ? AbortSignal.timeout(timeoutMs) : undefined);
  let response: Response;
  try {
    response = await localFetch(`${base(server)}${path}`, { method: init.method, body: init.body as string | undefined, headers: headers(server), signal });
  } catch (e) {
    throw new Error(`Could not reach the language model server at ${base(server)}.`, { cause: e });
  }
  if (!response.ok) throw new Error(failure(response.status, await response.text()));
  return response.json();
}

const moreContext = "Raise the model's context on its server (on an AI Node: Models and hardware, Context), or pick a model with more.";

const tooLong = "is longer than the model's context";
// Goes by the text, as the refusal can come from another member's node.
export const isTooLong = (error: unknown): boolean => error instanceof Error && error.message.includes(tooLong);

// What a refusal means for the person: llama.cpp names a request longer than the model's context.
function failure(status: number, body: string): string {
  let error: { type?: string; n_prompt_tokens?: number; n_ctx?: number } | undefined;
  try {
    error = JSON.parse(body)?.error;
  } catch {
    // Not JSON: shown as it came.
  }
  if (error?.type === "exceed_context_size_error" && error.n_ctx)
    return `The request (${error.n_prompt_tokens ?? "more"} tokens) ${tooLong} (${error.n_ctx} tokens). ${moreContext}`;
  return `The language model server answered ${status}: ${body.slice(0, 200)}`;
}

const usualTokens = 512;
// The `maxTokens` of a request made only to have its messages read: a server writes at least one.
export const onlyRead = 1;
// A model's thinking counts against the room for its answer, so it gets a part of it. Quick jobs, with answers up to
// `quickTokens` (tags, a code suggestion), go without.
const thinkingShare = 2 / 3;
const quickTokens = 1000;

// Keeps thinking to so many tokens, 0 for none. The number is llama.cpp's (since b8300): a strict server refuses a
// request with a field it doesn't know.
const thinkingUpTo = (tokens: number, llamaCpp: boolean): Record<string, unknown> => ({
  ...(tokens ? {} : { reasoning_effort: "none" }),
  ...(llamaCpp ? { thinking_budget_tokens: tokens } : {}),
});

// `cut`: what ended the answer early, the tokens asked for or the model's context.
interface Answer { reply: LlmReply; cut: "limit" | "context" | null }

const cutReasons = {
  limit: "The model ran out of room for its answer. Try again, or ask for less at once.",
  context: `The model ran out of room for its answer: the request nearly fills its context. ${moreContext}`,
};
const notUsable = "The model's answer wasn't usable. Try again, or pick another model.";

const heldOf = (data: { timings?: { cache_n?: unknown } }): number | null => (typeof data.timings?.cache_n === "number" ? data.timings.cache_n : null);

async function answerTo(server: LlmServer, body: Record<string, unknown>, signal?: AbortSignal): Promise<Answer> {
  const started = Date.now();
  const data = await request(server, forAsker("/v1/chat/completions", server.asker), { method: "POST", body: JSON.stringify(body), signal });
  const choice = data?.choices?.[0];
  const written = Number(data?.usage?.completion_tokens) || 0;
  const ended = written && written < Number(body.max_tokens) ? "context" : "limit";
  const cut = choice?.finish_reason === "length" ? ended : null;
  // Some servers send no text at all when the model was still thinking.
  const text = choice?.message?.content ?? (cut ? "" : null);
  if (typeof text !== "string") throw new Error("The language model server sent no text.");
  const held = heldOf(data);
  return {
    cut,
    reply: {
      text: text.trim(),
      promptTokens: Number(data.usage?.prompt_tokens) || 0,
      ...(held !== null && { heldTokens: held }),
      completionTokens: written,
      tokensPerSecond: Number(data.timings?.predicted_per_second) || null,
      ms: Date.now() - started,
    },
  };
}

export async function llmComplete(server: LlmServer, messages: LlmMessage[], options: LlmOptions = {}): Promise<LlmReply> {
  return slot(server, async () => {
    const maxTokens = options.maxTokens ?? usualTokens;
    const body: Record<string, unknown> = {
      messages, max_tokens: maxTokens, temperature: options.temperature ?? 0.3, stream: false,
    };
    if (server.model?.trim()) body.model = server.model.trim();
    if (options.schema) body.response_format = { type: "json_schema", json_schema: { name: "reply", strict: true, schema: options.schema } };
    const ask = (limits: Record<string, unknown>) => answerTo(server, { ...body, ...limits }, options.signal);
    // An empty text is an answer too, unless the model was cut off before it wrote any.
    const usable = ({ reply, cut }: Answer) => (options.schema ? isJson(reply.text) : !!reply.text || !cut || maxTokens === onlyRead);

    const llamaCpp = await onLlamaCpp(server);
    // Another server may think although it was asked not to: many ignore settings they don't know.
    const mayThink = !llamaCpp || (options.think !== false && maxTokens > quickTokens);
    const firstTry = () => {
      if (llamaCpp) return ask(thinkingUpTo(mayThink ? Math.round(maxTokens * thinkingShare) : 0, true));
      if (options.think !== false) return ask({});
      // Strict servers refuse such a setting.
      return ask({ chat_template_kwargs: { enable_thinking: false } }).catch((e) => {
        if (e instanceof Error && /answered (400|422)/.test(e.message)) return ask({});
        throw e;
      });
    };
    let answer = await firstTry();
    if (mayThink && !usable(answer)) {
      // Once more without thinking, which is what usually took the room. A server that can't turn it off refuses.
      const first = answer.reply;
      const again = await ask(thinkingUpTo(0, llamaCpp)).catch(() => null);
      options.signal?.throwIfAborted();
      if (again) {
        const { reply, cut } = again;
        // The second try holds what the first one read.
        answer = { cut, reply: { ...reply, heldTokens: first.heldTokens, completionTokens: first.completionTokens + reply.completionTokens, ms: first.ms + reply.ms } };
      }
    }
    if (options.schema && !usable(answer)) throw new UnusableAnswer(answer.cut ? cutReasons[answer.cut] : notUsable, answer.reply);
    return answer.cut ? { ...answer.reply, cut: answer.cut } : answer.reply;
  }, options.signal);
}

// A chat as other programs send it, tool calls included, in the OpenAI form both ways and answered whole. Nothing is asked
// again or changed: the program knows what it wants.
export interface LlmCompletion {
  message: Record<string, unknown>;
  finish_reason: string;
  // `cached_tokens`: LlmReply `heldTokens`, under OpenAI's name.
  usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number; prompt_tokens_details?: { cached_tokens: number } };
}

export async function llmChat(server: LlmServer, body: Record<string, unknown>, signal?: AbortSignal): Promise<LlmCompletion> {
  return slot(server, async () => {
    const data = await request(server, forAsker("/v1/chat/completions", server.asker), {
      method: "POST", signal, body: JSON.stringify({ ...body, ...(server.model?.trim() ? { model: server.model.trim() } : {}), stream: false }),
    });
    const choice = data?.choices?.[0];
    if (!choice?.message || typeof choice.message !== "object") throw new Error("The language model server sent no answer.");
    const [read, written, held] = [Number(data.usage?.prompt_tokens) || 0, Number(data.usage?.completion_tokens) || 0, heldOf(data)];
    return {
      message: choice.message, finish_reason: String(choice.finish_reason ?? "stop"),
      usage: { prompt_tokens: read, completion_tokens: written, total_tokens: read + written, ...(held !== null && { prompt_tokens_details: { cached_tokens: held } }) },
    };
  }, signal);
}

function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

// What an answer to a request with a schema says.
export function jsonOf<T>(reply: LlmReply): T {
  if (!isJson(reply.text)) throw new UnusableAnswer(notUsable, reply);
  return JSON.parse(reply.text) as T;
}

export async function llmJson<T>(server: LlmServer, messages: LlmMessage[], schema: Record<string, unknown>,
  options: Omit<LlmOptions, "schema"> = {}): Promise<{ value: T; reply: LlmReply }> {
  const reply = await llmComplete(server, messages, { ...options, schema });
  return { value: jsonOf<T>(reply), reply };
}

// The models the server offers (llama.cpp lists the one it loaded, or the router's models).
export async function llmModels(server: LlmServer): Promise<string[]> {
  const data = await request(server, "/v1/models", {}, 8000);
  return (Array.isArray(data?.data) ? data.data : []).map((m: { id?: unknown }) => String(m.id));
}

const visionCache = new Map<string, Promise<boolean>>();

// Whether the model on the server takes pictures (llama.cpp lists input modalities when a vision projector is loaded).
export function llmSeesPictures(server: LlmServer): Promise<boolean> {
  const key = `${base(server)}|${server.model ?? ""}`;
  let known = visionCache.get(key);
  if (!known) {
    known = request(server, "/v1/models", {}, 8000).then((data) => {
      const models: { id?: string; architecture?: { input_modalities?: string[] }; capabilities?: string[] }[] = Array.isArray(data?.data) ? data.data : [];
      const model = models.find((m) => m.id === server.model) ?? models[0];
      return !!model?.architecture?.input_modalities?.includes("image");
    }).catch(() => false);
    visionCache.set(key, known);
  }
  return known;
}

// Context size per request slot, when the server says (llama.cpp's /props; a server with several models, like the AI
// Node or llama.cpp's router, answers for the one named).
export async function llmContextSize(server: LlmServer): Promise<number | null> {
  try {
    const data = await request(server, propsPath(server.model?.trim()), {}, 8000);
    const size = Number(data?.default_generation_settings?.n_ctx ?? data?.n_ctx);
    return size > 0 ? size : null;
  } catch {
    return null;
  }
}

// Vectors for texts, in order (an embedding model, llama.cpp with --embedding).
export async function llmEmbed(server: LlmServer, inputs: string[], signal?: AbortSignal): Promise<number[][]> {
  return slot(server, async () => {
    const data = await request(server, forAsker("/v1/embeddings", server.asker), {
      method: "POST", signal, body: JSON.stringify({ input: inputs, ...(server.model?.trim() ? { model: server.model.trim() } : {}) }),
    });
    const rows: { embedding?: number[]; index?: number }[] = Array.isArray(data?.data) ? data.data : [];
    if (rows.length !== inputs.length) throw new Error("The embedding server sent the wrong number of vectors.");
    return rows.toSorted((a, b) => (a.index ?? 0) - (b.index ?? 0)).map((r) => r.embedding ?? []);
  }, signal);
}
