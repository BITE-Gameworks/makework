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
