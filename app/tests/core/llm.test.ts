import { afterEach, describe, expect, it, vi } from "vitest";
import { llmChat, llmComplete, ollamaLoaded } from "../../src/core/llm";

afterEach(() => vi.unstubAllGlobals());

describe("refusals", () => {
  it("says what to do when a request is longer than the model's context", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => (String(url).includes("/props") ? { ok: true, json: async () => ({ total_slots: 1 }) } : {
      ok: false, status: 400,
      text: async () => JSON.stringify({ error: { code: 400, type: "exceed_context_size_error", n_prompt_tokens: 4878, n_ctx: 4096 } }),
    })));
    await expect(llmComplete({ baseUrl: "http://context-test" }, [{ role: "user", content: "x" }])).rejects.toThrow(/4878 tokens\) is longer than the model's context \(4096 tokens\)/);
  });
});

describe("what a model still held", () => {
  const answering = (timings?: object) => vi.stubGlobal("fetch", vi.fn(async (url: string) => (String(url).includes("/props") ? Response.json({ total_slots: 1 }) : Response.json({
    choices: [{ message: { role: "assistant", content: "hi" } }], usage: { prompt_tokens: 100, completion_tokens: 20 }, timings,
  }))));
  const ask = [{ role: "user" as const, content: "x" }];

  it("is told with its reply where llama.cpp says so", async () => {
    answering({ cache_n: 90, prompt_n: 10 });
    expect(await llmComplete({ baseUrl: "http://holds" }, ask)).toMatchObject({ promptTokens: 100, heldTokens: 90 });
    expect((await llmChat({ baseUrl: "http://holds" }, { messages: ask })).usage)
      .toEqual({ prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, prompt_tokens_details: { cached_tokens: 90 } });
  });

  it("is left out of the reply where the server says nothing", async () => {
    answering();
    const reply = await llmComplete({ baseUrl: "http://says-nothing" }, ask);
    expect(reply).not.toHaveProperty("heldTokens");
    expect((await llmChat({ baseUrl: "http://says-nothing" }, { messages: ask })).usage).toEqual({ prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 });
  });
});

it("tells the models Ollama has in memory, and nothing of other servers", async () => {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url === "http://ollama/api/ps") return Response.json({ models: [{ name: "qwen3:8b", model: "qwen3:8b", expires_at: "2026-01-01T00:00:00Z" }] });
    // What LM Studio says to a call it doesn't know.
    return url.startsWith("http://studio") ? Response.json({ error: "Unexpected endpoint or method." }) : new Response("", { status: 404 });
  }));
  expect(await ollamaLoaded({ baseUrl: "http://ollama/v1" })).toEqual(["qwen3:8b"]);
  expect(await ollamaLoaded({ baseUrl: "http://studio" })).toBeNull();
  expect(await ollamaLoaded({ baseUrl: "http://another" })).toBeNull();
});

describe("thinking", () => {
  it("asks for none, and asks again without the setting when the server refuses it", async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes("/props")) return { ok: true, json: async () => ({ total_slots: 1 }) };
      bodies.push(JSON.parse(String(init?.body)));
      return bodies.length === 1 ? { ok: false, status: 400, text: async () => "Unrecognized request argument" }
        : { ok: true, json: async () => ({ choices: [{ message: { content: "hi" } }] }) };
    }));
    expect((await llmComplete({ baseUrl: "http://think-test" }, [{ role: "user", content: "x" }], { think: false })).text).toBe("hi");
    expect(bodies.map((b) => b.chat_template_kwargs)).toEqual([{ enable_thinking: false }, undefined]);
  });
});

describe("room for an answer", () => {
  const llamaCpp = { total_slots: 1, default_generation_settings: { n_ctx: 8000 } };
  // What an AI Node says when the model runs in Ollama or LM Studio.
  const passedOn = { total_slots: 1 };
  const schema = { type: "object" };
  const ask = [{ role: "user" as const, content: "x" }];
  type Given = { content: string | null; cut?: boolean; written?: number; held?: number } | { refused: number };

  // Each test names its own server: what one says about itself is asked once.
  function serve(name: string, props: object | null, given: Given[]) {
    const sent: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: { body?: string }) => {
      if (String(url).includes("/props")) return props ? Response.json(props) : new Response("", { status: 404 });
      sent.push(JSON.parse(init!.body!));
      const next = given.shift()!;
      if ("refused" in next) return new Response("unknown field", { status: next.refused });
      return Response.json({
        choices: [{ finish_reason: next.cut ? "length" : "stop", message: { content: next.content } }],
        usage: { prompt_tokens: 100, completion_tokens: next.written ?? 10 },
        ...(next.held !== undefined && { timings: { cache_n: next.held } }),
      });
    }));
    return { server: { baseUrl: `http://${name}`, model: "m" }, sent };
  }

  it("says what cut a plain answer short", async () => {
    const limit = serve("cut-limit", llamaCpp, [{ content: "", cut: true, written: 128 }]);
    expect(await llmComplete(limit.server, ask, { maxTokens: 128 })).toMatchObject({ text: "", cut: "limit" });
    const context = serve("cut-context", llamaCpp, [{ content: "a", cut: true, written: 40 }]);
    expect(await llmComplete(context.server, ask, { maxTokens: 128 })).toMatchObject({ text: "a", cut: "context" });
    const whole = serve("not-cut", llamaCpp, [{ content: "a" }]);
    expect(await llmComplete(whole.server, ask, { maxTokens: 128 })).not.toHaveProperty("cut");
  });

  it("limits thinking, and asks once more without it when the answer was cut", async () => {
    const { server, sent } = serve("thinks", llamaCpp, [{ content: "", cut: true, written: 1500, held: 0 }, { content: '{"ok":true}', written: 20, held: 99 }]);
    const reply = await llmComplete(server, ask, { schema, maxTokens: 1500 });
    // What the second try held was read for the first.
    expect(reply).toMatchObject({ text: '{"ok":true}', promptTokens: 100, heldTokens: 0, completionTokens: 1520 });
    expect(sent).toMatchObject([{ max_tokens: 1500, thinking_budget_tokens: 1000 }, { max_tokens: 1500, reasoning_effort: "none", thinking_budget_tokens: 0 }]);
    expect(sent[0]).not.toHaveProperty("reasoning_effort");
  });

  it.each([["another server", null], ["a model an AI Node passes on", passedOn]])("sends %s no fields it may refuse, only the usual one to turn thinking off", async (name, props) => {
    // No text at all is how some servers say that the model was still thinking.
    const { server, sent } = serve(name.replaceAll(" ", "-"), props, [{ content: null, cut: true }, { content: "{}" }]);
    expect((await llmComplete(server, ask, { schema, maxTokens: 1500 })).text).toBe("{}");
    expect(sent.map((body) => [body.reasoning_effort, body.thinking_budget_tokens])).toEqual([[undefined, undefined], ["none", undefined]]);
  });

  it("goes without thinking when asked to, however long the answer may get", async () => {
    const { server, sent } = serve("asked-not-to", llamaCpp, [{ content: "{}" }]);
    expect((await llmComplete(server, ask, { schema, maxTokens: 3000, think: false })).text).toBe("{}");
    expect(sent).toMatchObject([{ max_tokens: 3000, reasoning_effort: "none", thinking_budget_tokens: 0 }]);
    // One that ignores the setting, so its model thought all the same.
    const other = serve("ignores-it", null, [{ content: null, cut: true }, { content: "{}" }]);
    expect((await llmComplete(other.server, ask, { schema, maxTokens: 3000, think: false })).text).toBe("{}");
    expect(other.sent.map((body) => [body.chat_template_kwargs, body.reasoning_effort])).toEqual([[{ enable_thinking: false }, undefined], [undefined, "none"]]);
  });

  it("does quick jobs without thinking, and takes nothing for an answer", async () => {
    const { server, sent } = serve("quick", llamaCpp, [{ content: "" }, { content: "{}" }]);
    expect((await llmComplete(server, ask, { maxTokens: 128 })).text).toBe("");
    // A yes or no for each of a hundred tags.
    expect((await llmComplete(server, ask, { schema, maxTokens: 840 })).text).toBe("{}");
    expect(sent).toMatchObject([{ reasoning_effort: "none", thinking_budget_tokens: 0 }, { reasoning_effort: "none", thinking_budget_tokens: 0 }]);
    const other = serve("quick-elsewhere", null, [{ content: "" }]);
    expect((await llmComplete(other.server, ask, { maxTokens: 128 })).text).toBe("");
    expect(other.sent).toHaveLength(1);
  });

  it("asks a server about itself again after a minute, since it may run another model by then", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const before = serve("changes", null, [{ content: "{}" }]);
    await llmComplete(before.server, ask, { schema, maxTokens: 1500 });
    vi.setSystemTime(Date.now() + 61_000);
    const after = serve("changes", llamaCpp, [{ content: "{}" }]);
    await llmComplete(after.server, ask, { schema, maxTokens: 1500 });
    vi.useRealTimers();
    expect([before.sent[0].thinking_budget_tokens, after.sent[0].thinking_budget_tokens]).toEqual([undefined, 1000]);
  });

  it.each<[string, Given[], RegExp]>([
    ["cut twice", [{ content: "", cut: true, written: 1500 }, { content: '{"a":', cut: true, written: 1500 }], /ran out of room for its answer\. Try again/],
    ["cut by its context", [{ content: "", cut: true, written: 40 }, { content: "", cut: true, written: 40 }], /nearly fills its context\. Raise the model's context/],
    ["never JSON", [{ content: "Sure!" }, { content: "Sure!" }], /wasn't usable/],
    ["can't stop thinking", [{ content: "", cut: true, written: 1500 }, { refused: 400 }], /ran out of room for its answer\. Try again/],
  ])("says in plain words what went wrong: %s", async (name, given, why) => {
    const { server } = serve(name.replaceAll(/\W/g, "-"), llamaCpp, given);
    const failed = await llmComplete(server, ask, { schema, maxTokens: 1500 }).catch((e: unknown) => e);
    // Views show such an error's own words, and whoever asked counts its tokens.
    expect(failed).toMatchObject({ name: "ShownError", message: expect.stringMatching(why), reply: { promptTokens: 100 } });
  });
});
