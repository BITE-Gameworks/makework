import { afterEach, describe, expect, it, vi } from "vitest";
import { llmComplete } from "../../src/core/llm";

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
