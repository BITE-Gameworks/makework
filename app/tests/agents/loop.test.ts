import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stopJob } from "../../src/agents/jobs";
import { runTask } from "../../src/agents/loop";
import { useAgentSource } from "../../src/agents/source";
import { removeOwnSource, saveOwnSource, setAiEnabled } from "../../src/core/ai";
import type { AgentSkill, BotContext } from "../../src/plugins/types";

const contextTokens = 8000;
const page = "A page about something, longer than a small model can take in. ".repeat(330);
const skill = (name: string, lookup: boolean, args: AgentSkill["args"], says: string): AgentSkill =>
  ({ name, description: name, lookup, args, permissions: [], run: async () => says });

type Step = { tool: string; args: Record<string, string> };
type Request = { messages: { role: string; content: string }[]; max_tokens: number; reasoning_effort?: string; thinking_budget_tokens?: number };
const read = (url: string): Step => ({ tool: "read_page", args: { url } });
const reply: Step = { tool: "reply", args: { text: "It is new." } };

// Answers as llama.cpp does: a request longer than its context is refused, and an answer ends where its room does.
// `thinks`: the tokens the model spends before each answer unless told not to.
function llamaCpp(steps: Step[], thinks: number, answers = true) {
  const requests: { prompt: number }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: { body?: string; signal?: AbortSignal }) => {
    if (url.endsWith("/v1/models")) return Response.json({ data: [{ id: "small" }] });
    if (url.includes("/props")) return Response.json({ total_slots: 1, default_generation_settings: { n_ctx: contextTokens } });
    if (!answers) return new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("stopped"))));
    const asked = JSON.parse(init!.body!) as Request;
    const prompt = Math.round(asked.messages.reduce((sum, m) => sum + m.content.length, 0) / 4);
    requests.push({ prompt });
    if (prompt > contextTokens) return Response.json({ error: { type: "exceed_context_size_error", n_prompt_tokens: prompt, n_ctx: contextTokens } }, { status: 400 });
    const thinking = asked.reasoning_effort === "none" ? 0 : Math.min(thinks, asked.thinking_budget_tokens ?? Infinity);
    const room = Math.min(asked.max_tokens, contextTokens - prompt);
    const cut = !steps.length || thinking + 50 > room;
    return Response.json({
      choices: [{ finish_reason: cut ? "length" : "stop", message: { content: cut ? "" : JSON.stringify(steps.shift()) } }],
      usage: { prompt_tokens: prompt, completion_tokens: cut ? room : thinking + 50 },
    });
  }));
  return requests;
}

type Posted = { text: string; steps?: string[]; buttons?: { command: string }[] };
function bot() {
  const posts: Posted[] = [];
  const context = {
    workspaceId: "w", userId: 7, bot: { id: 9, type: "agent", nickname: "Scout", config: {} },
    api: { read: async () => [] }, channels: async () => [{ id: 1, name: "general", type: "chat" }], member: () => ({ displayName: "Sam" }),
    granted: () => false, can: () => false, log: async () => {}, typing: () => {}, leave: () => {},
    post: async (_channel: number, text: string, options: object) => posts.push({ text, ...options }),
  } as unknown as BotContext;
  return { context, posts };
}

const used: number[] = [];
const run = (context: BotContext, tokenLimit = async () => 0) => runTask(context, {
  ai: { model: "small" }, persona: "You help.", asker: "Sam", askerId: 7, request: "what is new?", history: [], channelId: 1, threadId: null,
  onUsage: (r) => used.push(r.completionTokens), tokenLimit,
});

describe("an agent's task", () => {
  beforeEach(() => {
    setAiEnabled(true);
    saveOwnSource({ id: "a", label: "A", kind: "openai", url: "http://llama" });
    useAgentSource({
      skills: () => [skill("read_page", true, { url: "string" }, page), skill("make_note", false, { text: "string" }, "Made a note.")],
      indexer: () => undefined, mentions: () => undefined, references: () => undefined,
    });
    used.length = 0;
  });
  afterEach(async () => {
    await removeOwnSource("a");
    setAiEnabled(false);
    vi.unstubAllGlobals();
  });

  it("answers after reading more than the model's context holds", async () => {
    const requests = llamaCpp([read("a"), read("b"), read("c"), reply], 900);
    const { context, posts } = bot();
    expect(await run(context)).toEqual({ ok: true, text: "It is new." });
    expect(posts).toMatchObject([{ text: "<@7> It is new.", steps: ["Looked: read page a", "Looked: read page b", "Looked: read page c"] }]);
    // Each was answered at the first try, with room left to think.
    expect(requests).toHaveLength(4);
    expect(Math.max(...requests.map((r) => r.prompt))).toBeLessThan(contextTokens - 1400);
  });

  it("posts what it did, why it stopped and a way to undo it when the model gives no answer", async () => {
    llamaCpp([{ tool: "make_note", args: { text: "x" } }], 0);
    const { context, posts } = bot();
    const ended = await run(context);
    expect(ended).toEqual({ ok: false, text: expect.stringMatching(/^I could not finish: The model ran out of room for its answer\./) });
    expect(posts).toMatchObject([{ text: `<@7> ${ended.text}`, steps: ["Made a note."], buttons: [{ command: "/undo" }] }]);
    // The answer that never came counts as well, both tries of it.
    expect(used).toEqual([50, 3000]);
  });

  it("stops at its token limit, and works on when the limit is raised while the model thinks", async () => {
    const steps = () => [read("a"), read("b"), read("c"), reply];
    llamaCpp(steps(), 900);
    const stopped = bot();
    expect(await run(stopped.context, async () => 5000)).toEqual({ ok: false, text: expect.stringMatching(/^I stopped\. This job used [\d,]+ tokens, over the limit of 5,000\./) });
    expect(stopped.posts).toMatchObject([{ steps: ["Looked: read page a"] }]);

    const requests = llamaCpp(steps(), 900);
    const raised = bot();
    expect(await run(raised.context, async () => (requests.length < 2 ? 5000 : 50_000))).toEqual({ ok: true, text: "It is new." });
  });

  it("says that it was stopped when someone stops it while the model works", async () => {
    llamaCpp([], 0, false);
    const { context, posts } = bot();
    const running = run(context);
    await vi.waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).endsWith("/completions"))).toBe(true));
    expect(stopJob(9)).toBe(true);
    expect(await running).toEqual({ ok: false, text: "I stopped. Stopped." });
    expect(posts).toHaveLength(1);
  });
});
