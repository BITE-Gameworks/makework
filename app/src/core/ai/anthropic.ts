// Claude through the Anthropic API, with the same messages and replies as core/llm.ts.
import type Anthropic from "@anthropic-ai/sdk";
import type { LlmMessage, LlmOptions, LlmPart, LlmReply } from "../llm";

export const defaultClaudeModel = "claude-opus-5-5";

export interface ClaudeModel { id: string; name: string; contextSize: number | null; seesPictures: boolean }

const clients = new Map<string, Promise<Anthropic>>();

function client(apiKey: string | null): Promise<Anthropic> {
  if (!apiKey) return Promise.reject(new Error("This Claude source has no API key (Settings > AI)."));
  let made = clients.get(apiKey);
  if (!made) {
    // The key is the user's own, kept on this device, and only sent to Anthropic.
    made = import("@anthropic-ai/sdk").then(({ default: Sdk }) => new Sdk({ apiKey, dangerouslyAllowBrowser: true }));
    clients.set(apiKey, made);
  }
  return made;
}

const modelLists = new Map<string, Promise<ClaudeModel[]>>();

export function claudeModels(apiKey: string | null): Promise<ClaudeModel[]> {
  const key = apiKey ?? "";
  let list = modelLists.get(key);
  if (!list) {
    list = (async () => {
      const found: ClaudeModel[] = [];
      for await (const m of (await client(apiKey)).models.list()) {
        found.push({
          id: m.id, name: m.display_name, contextSize: m.max_input_tokens ?? null,
          seesPictures: m.capabilities?.image_input?.supported ?? true,
        });
      }
      return found;
    })();
    list.catch(() => modelLists.delete(key));
    modelLists.set(key, list);
  }
  return list;
}

function imageBlock(url: string): Anthropic.ImageBlockParam {
  const data = /^data:(image\/(?:png|jpeg|gif|webp));base64,(.*)$/s.exec(url);
  if (data) return { type: "image", source: { type: "base64", media_type: data[1] as "image/png", data: data[2] } };
  return { type: "image", source: { type: "url", url } };
}

const blocks = (content: string | LlmPart[]): string | Anthropic.ContentBlockParam[] =>
  typeof content === "string" ? content
    : content.map((p) => (p.type === "text" ? { type: "text" as const, text: p.text } : imageBlock(p.image_url.url)));

let running = 0;
export const claudeBusy = () => running;

export async function claudeComplete(apiKey: string | null, model: string, messages: LlmMessage[], options: LlmOptions = {}): Promise<LlmReply> {
  const sdk = await client(apiKey);
  const system = messages.filter((m) => m.role === "system").map((m) => (typeof m.content === "string" ? m.content : "")).join("\n\n");
  const turns = messages.filter((m) => m.role !== "system")
    .map((m): Anthropic.MessageParam => ({ role: m.role as "user" | "assistant", content: blocks(m.content) }));
  // Claude refuses schemas with limits on lengths; this turns them into descriptions.
  const schema = options.schema && (await import("@anthropic-ai/sdk/lib/transform-json-schema")).transformJSONSchema(options.schema as Parameters<typeof import("@anthropic-ai/sdk/lib/transform-json-schema").transformJSONSchema>[0]);
  const short = (options.maxTokens ?? 512) <= 512;
  const started = Date.now();
  running++;
  try {
    // Thinking counts against max_tokens, so the reply's own limit gets room on top.
    const response = await sdk.messages.create({
      model, max_tokens: (options.maxTokens ?? 512) + 8000, messages: turns,
      ...(system ? { system } : {}),
      output_config: {
        effort: short ? "low" : "medium",
        ...(schema ? { format: { type: "json_schema" as const, schema: schema as Record<string, unknown> } } : {}),
      },
    }, { signal: options.signal });
    if (response.stop_reason === "refusal") throw new Error("Claude declined this request.");
    const text = response.content.map((b) => (b.type === "text" ? b.text : "")).join("").trim();
    return {
      text, promptTokens: response.usage.input_tokens, completionTokens: response.usage.output_tokens,
      tokensPerSecond: null, ms: Date.now() - started,
    };
  } finally {
    running--;
  }
}
