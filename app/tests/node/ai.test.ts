import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NodeAi } from "../../src/node/ai";
import { checkAiRequest } from "../../src/p2p/nodeAi";

const chat = (model: string) => ({ kind: "chat" as const, model, messages: [{ role: "user" as const, content: "hi" }] });

function serve() {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url.endsWith("/v1/models")) return { ok: true, json: async () => ({ data: [{ id: "small" }] }) };
    if (url.includes("/props")) return { ok: true, json: async () => ({ total_slots: 1, n_ctx: 4096 }) };
    return { ok: true, json: async () => ({ choices: [{ message: { content: "hello" } }], usage: { prompt_tokens: 30, completion_tokens: 20 } }) };
  }));
}

describe("NodeAi", () => {
  let ai: NodeAi | null = null;
  afterEach(async () => {
    await ai?.close();
    vi.unstubAllGlobals();
  });
  const open = () => (ai = new NodeAi(mkdtempSync(join(tmpdir(), "nodeai-")), async () => [{ name: "Box", kind: "openai", url: "http://box:8080" }]));

  it("lists its models and answers with them, counting each member's tokens", async () => {
    serve();
    const node = open();
    expect((await node.models()).models).toEqual([{ id: "small", busy: 0, vision: false, context: 4096 }]);
    const reply = await node.run("w", 5, 0, chat("small"));
    expect(reply).toMatchObject({ ok: true, reply: { text: "hello" } });
    expect(node.used("w", 5)).toBe(50);
    expect(node.used("w", 6)).toBe(0);
  });

  it("refuses past the daily limit and models it doesn't have", async () => {
    serve();
    const node = open();
    await node.run("w", 5, 40, chat("small"));
    expect(await node.run("w", 5, 40, chat("small"))).toMatchObject({ ok: false, error: expect.stringMatching(/today's 40 tokens/) });
    expect(await node.run("w", 5, 0, chat("big"))).toEqual({ ok: false, error: "This node doesn't offer big." });
  });

  it("keeps its sources' addresses out of errors", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url.endsWith("/v1/models")) return { ok: true, json: async () => ({ data: [{ id: "small" }] }) };
      throw new Error("refused");
    }));
    const reply = await open().run("w", 5, 0, chat("small"));
    expect(reply.ok).toBe(false);
    expect(JSON.stringify(reply)).not.toContain("box:8080");
  });

  it("stops requests, waiting or running, and counts no tokens for them", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: { signal?: AbortSignal }) => {
      if (url.endsWith("/v1/models")) return { ok: true, json: async () => ({ data: [{ id: "small" }] }) };
      if (url.includes("/props")) return { ok: true, json: async () => ({ total_slots: 1 }) };
      return new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)));
    }));
    const node = ai = new NodeAi(mkdtempSync(join(tmpdir(), "nodeai-")), async () => [{ name: "Slow", kind: "openai", url: "http://slow:8080" }]);
    const first = new AbortController();
    const second = new AbortController();
    const running = node.run("w", 5, 0, chat("small"), first.signal);
    const waiting = node.run("w", 5, 0, chat("small"), second.signal);
    await vi.waitFor(async () => expect((await node.models()).models[0].busy).toBe(2));
    second.abort();
    expect(await waiting).toEqual({ ok: false, error: "Stopped." });
    expect((await node.models()).models[0].busy).toBe(1);
    first.abort();
    expect(await running).toEqual({ ok: false, error: "Stopped." });
    expect((await node.models()).models[0].busy).toBe(0);
    expect(node.used("w", 5)).toBe(0);
  });
});

describe("checkAiRequest", () => {
  it("takes chats and embeddings and refuses the rest", () => {
    expect(checkAiRequest(chat("m"))).toEqual(chat("m"));
    expect(checkAiRequest({ kind: "embed", model: "e", texts: ["a"] })).toMatchObject({ kind: "embed" });
    expect(checkAiRequest({ kind: "chat", model: "m", messages: [{ role: "tool", content: "x" }] })).toBe("A message is not valid.");
    expect(checkAiRequest({ kind: "image", model: "m" })).toBe("Unknown kind of request.");
    expect(checkAiRequest(null)).toBe("Name a model.");
  });
});
