import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NodeAi, tokensPerImage } from "../../src/node/ai";
import { tokensPerSound, tokensPerVideo } from "../../src/core/ai/serve";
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
    expect((await node.models()).models).toEqual([{ id: "small", busy: 0, vision: false, context: 4096, tools: true }]);
    const reply = await node.run("w", 5, 0, chat("small"));
    expect(reply).toMatchObject({ ok: true, reply: { text: "hello" } });
    expect(node.used("w", 5)).toBe(50);
    expect(node.used("w", 6)).toBe(0);
  });

  describe("what llama.cpp still held", () => {
    // One slot that holds the last request, also of whoever stopped waiting. A token a character, and one for the answer.
    const says = { hang: false, answer: "hello" };
    let node: NodeAi;
    beforeEach(() => {
      Object.assign(says, { hang: false, answer: "hello" });
      let held = "";
      vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
        if (url.endsWith("/v1/models")) return Response.json({ data: [{ id: "small" }] });
        if (url.includes("/props")) return Response.json({ total_slots: 1 });
        const asked = JSON.parse(String(init!.body)).messages.map((m: { content: string }) => m.content).join("");
        let same = 0;
        while (same < held.length && held[same] === asked[same]) same++;
        held = asked;
        if (says.hang) await new Promise((_, reject) => init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason)));
        return Response.json({ choices: [{ message: { role: "assistant", content: says.answer } }], usage: { prompt_tokens: asked.length, completion_tokens: 1 }, timings: { cache_n: same } });
      }));
      node = open();
    });
    const [docs, others] = ["d".repeat(10_000), "o".repeat(10_000)];
    const messages = (text: string, code: string) => [{ role: "system" as const, content: text }, { role: "user" as const, content: code }];
    // What a request adds to a member's tokens of today.
    const cost = async (user: number, text: string, code: string, more: object = {}, signal?: AbortSignal) => {
      const before = node.used("w", user);
      const reply = await node.run("w", user, 0, { kind: "chat", model: "small", messages: messages(text, code), ...more }, { signal });
      return { reply, tokens: node.used("w", user) - before };
    };

    it("counts once, and in full for a member whose request it wasn't", async () => {
      expect((await cost(5, docs, "const a")).tokens).toBe(10_008);
      const again = (await cost(5, docs, "const ab")).tokens;
      expect(again).toBeGreaterThan(0);
      expect(again).toBeLessThan(100);
      expect((await cost(6, docs, "const abc")).tokens).toBe(10_010);
      expect((await cost(6, others, "const abc")).tokens).toBe(10_010);
      expect((await cost(6, others, "const abcd")).tokens).toBeLessThan(100);
    });

    it("isn't told to members, as it could be what others asked", async () => {
      await cost(5, docs, "const a");
      expect((await cost(6, docs, "const a")).reply).toMatchObject({ ok: true, reply: { promptTokens: 10_007, heldTokens: 0 } });
      const program = await node.run("w", 6, 0, { kind: "tools", model: "small", chat: { messages: messages(docs, "const a") } });
      expect(program).toMatchObject({ ok: true, completion: { usage: { prompt_tokens: 10_007, completion_tokens: 1, total_tokens: 10_008 } } });
      expect(program).not.toHaveProperty("completion.usage.prompt_tokens_details");
    });

    it("counts in full after a request that was stopped, which counted nothing", async () => {
      await cost(5, others, "const a");
      says.hang = true;
      const stop = new AbortController();
      const stopped = cost(5, docs, "const a", {}, stop.signal);
      await vi.waitFor(() => expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith("/completions"))).toHaveLength(2));
      stop.abort();
      expect((await stopped).tokens).toBe(0);
      says.hang = false;
      expect((await cost(5, docs, "const a")).tokens).toBe(10_008);
    });

    it("counts once for programs and answers that weren't usable too, whatever else is asked in between", async () => {
      const tools = { kind: "tools" as const, model: "small", chat: { messages: messages(docs, "const a") } };
      await node.run("w", 5, 0, tools);
      expect(node.used("w", 5)).toBe(10_008);
      await node.run("w", 5, 0, tools);
      expect(node.used("w", 5)).toBeLessThan(10_100);
      expect((await cost(7, docs, "const a")).tokens).toBe(10_008);
      expect((await cost(7, `Another kind. ${others}`, "x")).tokens).toBeGreaterThan(10_000);
      // This source holds only one request, so it reads the docs again.
      expect((await cost(7, docs, "const a")).tokens).toBe(10_008);
      const unusable = await cost(7, docs, "const a", { schema: { type: "object" }, maxTokens: 10 });
      expect(unusable.reply).toMatchObject({ ok: false });
      expect(unusable.tokens).toBeLessThan(100);
    });
  });

  it("refuses past the daily limit and models it doesn't have", async () => {
    serve();
    const node = open();
    await node.run("w", 5, 40, chat("small"));
    expect(await node.run("w", 5, 40, chat("small"))).toMatchObject({ ok: false, error: expect.stringMatching(/today's 40 tokens/) });
    expect(await node.run("w", 5, 0, chat("big"))).toEqual({ ok: false, error: "This node doesn't offer big." });
  });

  it("passes on another program's chat with its tools and the model's calls, counting its tokens", async () => {
    let sent: Record<string, unknown> = {};
    const message = { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "read", arguments: "{}" } }] };
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: { body?: string }) => {
      if (url.endsWith("/v1/models")) return Response.json({ data: [{ id: "small" }] });
      if (url.includes("/props")) return Response.json({ total_slots: 1 });
      sent = JSON.parse(init!.body!);
      return Response.json({ choices: [{ message, finish_reason: "tool_calls" }], usage: { prompt_tokens: 30, completion_tokens: 20 } });
    }));
    const node = open();
    const tools = [{ type: "function", function: { name: "read" } }];
    const request = checkAiRequest({ kind: "tools", model: "small", chat: { messages: [{ role: "user", content: "hi" }], tools, stream: true, api_key: "x" } });
    expect(await node.run("w", 5, 0, request as Exclude<typeof request, string>)).toEqual({
      ok: true, completion: { message, finish_reason: "tool_calls", usage: { prompt_tokens: 30, completion_tokens: 20, total_tokens: 50 } },
    });
    expect(sent).toEqual({ model: "small", messages: [{ role: "user", content: "hi" }], tools, stream: false });
    expect(node.used("w", 5)).toBe(50);
    expect(await node.run("w", 5, 40, request as Exclude<typeof request, string>)).toMatchObject({ ok: false, error: expect.stringMatching(/today's 40 tokens/) });
  });

  it("says which models can't be used with tools: Claude's", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ data: [{ id: "claude-x", display_name: "X" }], has_more: false })));
    ai = new NodeAi(mkdtempSync(join(tmpdir(), "nodeai-")), async () => [{ name: "Claude", kind: "anthropic", url: "", key: "k" }]);
    expect((await ai.models()).models).toMatchObject([{ id: "claude-x", tools: false }]);
    expect(await ai.run("w", 5, 0, { kind: "tools", model: "claude-x", chat: { messages: [{ role: "user", content: "hi" }] } }))
      .toEqual({ ok: false, error: "This node doesn't offer claude-x to other programs." });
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

  it("passes on web search, counting what comes back, and says so only when a source has it", async () => {
    const asked: string[] = [];
    let offered = true;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: { body?: string }) => {
      if (url.endsWith("/v1/search/status")) return Response.json({ offered });
      if (url.includes("/v1/search?")) {
        asked.push(url);
        return Response.json({ results: [{ title: "A", url: "https://example.com/a", snippet: "s" }, { title: "B", url: "file:///etc/passwd", snippet: "" }] });
      }
      if (url.endsWith("/v1/read")) return JSON.parse(init!.body!).url.includes("10.0.0.1")
        ? Response.json({ error: { message: "http://box:8080 says no" } }, { status: 422 }) : Response.json({ url: "https://example.com/a", text: "words", truncated: true });
      return url.endsWith("/v1/models") ? Response.json({ data: [] }) : Response.json({}, { status: 404 });
    }));
    const node = open();
    expect((await node.models()).search).toBe(true);
    const found = await node.run("w", 5, 0, { kind: "search", query: { query: "a b", time: "day" } });
    expect(found).toEqual({ ok: true, found: { results: [{ title: "A", url: "https://example.com/a", snippet: "s" }], answers: [], suggestions: [] } });
    expect(asked).toEqual(["http://box:8080/v1/search?q=a+b&time=day"]);
    expect(node.used("w", 5)).toBeGreaterThan(20);
    expect(await node.run("w", 6, 0, { kind: "read", url: "https://example.com/a" })).toEqual({ ok: true, page: { url: "https://example.com/a", text: "words", truncated: true } });
    expect(await node.run("w", 6, 0, { kind: "read", url: "http://10.0.0.1/" })).toEqual({ ok: false, error: "Box says no" });
    expect(await node.run("w", 5, 10, { kind: "search", query: { query: "x" } })).toMatchObject({ ok: false, error: expect.stringMatching(/today's 10 tokens/) });
    await node.close();
    offered = false;
    const without = open();
    expect((await without.models()).search).toBeUndefined();
    expect(await without.run("w", 5, 0, { kind: "search", query: { query: "x" } })).toEqual({ ok: false, error: "This node doesn't search the web." });
  });

  it("takes only searches and addresses that are well formed", () => {
    expect(checkAiRequest({ id: "1", kind: "search", query: { query: " a  b ", page: 2, extra: "x" } })).toEqual({ id: "1", kind: "search", query: { query: "a b", page: 2 } });
    expect(checkAiRequest({ kind: "search", query: { query: "" } })).toMatch(/something to search/);
    expect(checkAiRequest({ kind: "search", query: { query: "x", category: "files" } })).toMatch(/category/);
    expect(checkAiRequest({ kind: "search" })).toMatch(/something to search/);
    expect(checkAiRequest({ id: "1", kind: "page", ask: { do: "copy", id: "w", more: 1 } })).toEqual({ id: "1", kind: "page", ask: { do: "copy", id: "w" } });
    expect(checkAiRequest({ kind: "page", ask: { do: "go", id: "w", url: "file:///etc/passwd" } })).toMatch(/web address/);
    expect(checkAiRequest({ kind: "read", url: "javascript:alert(1)" })).toMatch(/web address/);
  });

  it("offers image models and makes images, counting each against the limit", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url.endsWith("/v1/images/models?layers=1")) return { ok: true, status: 200, json: async () => ({ data: [
        { id: "sd15", kind: "checkpoint", base_model: "SD 1.5", family: "sd1" },
        { id: "detail", kind: "lora", base_model: "SD 1.5", family: "sd1" },
        { id: "upscale-photo", kind: "upscaler", name: "Photos", scale: 4 },
      ] }) };
      if (url.endsWith("/v1/images/upscale")) return { ok: true, status: 200, json: async () => ({ data: [{ b64_json: "CCCC" }] }) };
      if (url.endsWith("/v1/images/generations")) return { ok: true, status: 200, json: async () => ({ data: [{ b64_json: "AAAA" }, { b64_json: "BBBB" }] }) };
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    }));
    const node = open();
    expect((await node.models()).images?.map((m) => m.id)).toEqual(["sd15", "detail", "upscale-photo"]);
    const request = { model: "sd15", prompt: "a fox", width: 512, height: 512, count: 2, loras: [{ model: "detail", weight: 1 }] };
    expect(await node.run("w", 5, 0, { kind: "image", request })).toEqual({ ok: true, images: ["data:image/png;base64,AAAA", "data:image/png;base64,BBBB"] });
    expect(node.used("w", 5)).toBe(2 * tokensPerImage);
    expect(await node.run("w", 5, 0, { kind: "image", request: { ...request, loras: [{ model: "other", weight: 1 }] } })).toMatchObject({ ok: false });
    const upscale = { model: "upscale-photo", image: "data:image/png;base64,AAAA" };
    expect(await node.run("w", 5, 0, { kind: "upscale", request: upscale })).toEqual({ ok: true, images: ["data:image/png;base64,CCCC"] });
    expect(node.used("w", 5)).toBe(3 * tokensPerImage);
  });

  it("offers video and audio models and sends back what they make, without voices of the owner", async () => {
    const asked: { url: string; body: Record<string, unknown> }[] = [];
    const audio = (extra: object) => ({ kind: "music", edits: [], seconds: 30, mostSeconds: 60, rate: 44100, ...extra });
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
      if (url.endsWith("/v1/videos/models")) return Response.json({ data: [{ id: "wan", video: { inputs: ["first"] } }] });
      if (url.endsWith("/v1/audio/models")) return Response.json({ data: [{ id: "tunes", audio: audio({}) }, { id: "rvc", audio: audio({ savedVoice: "rvc" }) }] });
      if (init?.method === "POST") {
        asked.push({ url, body: JSON.parse(init.body!) });
        return Response.json({ id: "j", status: "queued" });
      }
      if (url.endsWith("/j")) return Response.json({ id: "j", status: "completed" });
      if (url.endsWith("/content")) return Response.json({ mime_type: "video/mp4", b64_json: "AQID" });
      if (url.endsWith("/files")) return Response.json({ files: [{ name: "drums" }] });
      if (url.endsWith("/files/0")) return Response.json({ mime_type: "audio/wav", b64_json: "BAUG" });
      return Response.json({ data: [] });
    }));
    const node = open();
    const offered = await node.models();
    expect([offered.videos?.map((m) => m.id), offered.audio?.map((m) => m.id)]).toEqual([["wan"], ["tunes"]]);
    const size = { width: 640, height: 352, seconds: 2 };
    const [video, sound] = await Promise.all([
      node.run("w", 5, 0, { kind: "video", request: { model: "wan", prompt: "a fox", ...size } }),
      node.run("w", 5, 0, { kind: "audio", request: { model: "tunes", action: "make", prompt: "a song", audio: { mime_type: "audio/wav", b64_json: "BwgJ" } } }),
    ]);
    expect(video).toEqual({ ok: true, files: [{ name: "", mime_type: "video/mp4", b64_json: "AQID" }] });
    expect(sound).toEqual({ ok: true, files: [{ name: "drums", mime_type: "audio/wav", b64_json: "BAUG" }] });
    expect(asked.find((a) => a.url.includes("audio"))?.body.audio).toBe("BwgJ");
    expect(node.used("w", 5)).toBe(tokensPerVideo + tokensPerSound);
    expect(checkAiRequest({ kind: "audio", request: { model: "rvc", prompt: "", savedVoice: "x" } })).toMatch(/only be used by its owner/);
  });

  it("passes on web pages, each window for whoever opened it, and counts no tokens for them", async () => {
    const size = { width: 800, height: 600, scale: 1, touch: false };
    const asked: { ask: { do: string }; others?: boolean }[] = [];
    let status = { offered: true, pages: true, sharedPages: true };
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: { body?: string }) => {
      if (url.endsWith("/v1/search/status")) return Response.json(status);
      if (!url.endsWith("/v1/page")) return url.endsWith("/v1/models") ? Response.json({ data: [] }) : Response.json({}, { status: 404 });
      const body = JSON.parse(init!.body!);
      asked.push(body);
      if (body.ask.do === "open") return Response.json({ id: `w${asked.length}` });
      return Response.json(body.ask.do === "copy" ? { text: "words" } : {});
    }));
    const node = open();
    expect((await node.models()).pages).toBe(true);
    const page = (user: number, ask: object, own = false) => node.run("w", user, 1, { kind: "page", ask } as never, { own });
    expect(await page(5, { do: "open", size })).toEqual({ ok: true, shown: { id: "w1" } });
    expect(await page(5, { do: "copy", id: "w1" })).toEqual({ ok: true, shown: { text: "words" } });
    expect(await page(6, { do: "copy", id: "w1" })).toEqual({ ok: true, shown: { closed: true } });
    expect(await page(5, { do: "close", id: "w1" })).toEqual({ ok: true, shown: {} });
    expect(await page(5, { do: "copy", id: "w1" })).toEqual({ ok: true, shown: { closed: true } });
    expect(asked.map((a) => [a.ask.do, a.others])).toEqual([["open", true], ["copy", true], ["close", true]]);
    expect(node.used("w", 5)).toBe(0);
    await node.close();
    // An AI Node that opens pages for its owner only.
    status = { ...status, sharedPages: false };
    const own = open();
    expect((await own.models()).pages).toBeUndefined();
    expect((await own.models(true)).pages).toBe(true);
    expect(await own.run("w", 5, 0, { kind: "page", ask: { do: "open", size } })).toEqual({ ok: false, error: "This node doesn't open web pages." });
    expect(await own.run("w", 5, 0, { kind: "page", ask: { do: "open", size } }, { own: true })).toMatchObject({ ok: true });
    expect(asked.at(-1)).not.toHaveProperty("others");
  });

  it("stops requests, waiting or running, and counts no tokens for them", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: { signal?: AbortSignal }) => {
      if (url.endsWith("/v1/models")) return { ok: true, json: async () => ({ data: [{ id: "small" }] }) };
      if (url.includes("/props")) return { ok: true, json: async () => ({ total_slots: 1 }) };
      if (["images/models?layers=1", "videos/models", "audio/models", "search/status"].some((path) => url.endsWith(`/v1/${path}`))) return { ok: false, status: 404, json: async () => ({}) };
      return new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)));
    }));
    const node = ai = new NodeAi(mkdtempSync(join(tmpdir(), "nodeai-")), async () => [{ name: "Slow", kind: "openai", url: "http://slow:8080" }]);
    const first = new AbortController();
    const second = new AbortController();
    const running = node.run("w", 5, 0, chat("small"), { signal: first.signal });
    const waiting = node.run("w", 5, 0, chat("small"), { signal: second.signal });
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
  it("takes other programs' chats that are well formed", () => {
    const ask = (chat: unknown) => checkAiRequest({ kind: "tools", model: "m", chat });
    expect(ask({ messages: [{ role: "tool", tool_call_id: "c1", content: "done" }] })).toMatchObject({ kind: "tools" });
    expect(ask({ messages: [] })).toMatch(/no messages/);
    expect(ask({ messages: [{ role: "root", content: "x" }] })).toMatch(/not valid/);
    expect(ask({ messages: [{ role: "user", content: "x" }], tools: "all" })).toMatch(/tools are not valid/);
    expect(ask(undefined)).toMatch(/no messages/);
  });

  it("takes chats and embeddings and refuses the rest", () => {
    expect(checkAiRequest(chat("m"))).toEqual(chat("m"));
    expect(checkAiRequest({ kind: "embed", model: "e", texts: ["a"] })).toMatchObject({ kind: "embed" });
    expect(checkAiRequest({ kind: "chat", model: "m", messages: [{ role: "tool", content: "x" }] })).toBe("A message is not valid.");
    expect(checkAiRequest({ kind: "speech", model: "m" })).toBe("Unknown kind of request.");
    expect(checkAiRequest(null)).toBe("Name a model.");
  });

  it("takes image requests of a sensible size", () => {
    const image = { kind: "image", request: { model: "sd15", prompt: "a fox", width: 512, height: 512 } };
    expect(checkAiRequest(image)).toEqual(image);
    expect(checkAiRequest({ kind: "image", request: { ...image.request, width: 10000 } })).toBe("The size is not valid.");
    expect(checkAiRequest({ kind: "image", request: { ...image.request, count: 20 } })).toBe("Ask for 1 to 8 images.");
    expect(checkAiRequest({ kind: "image", request: { ...image.request, loras: [{ model: 1 }] } })).toBe("The LoRAs are not valid.");
    expect(checkAiRequest({ kind: "upscale", request: { model: "upscale-photo", image: "data:image/png;base64,AAAA" } })).toMatchObject({ kind: "upscale" });
    expect(checkAiRequest({ kind: "upscale", request: { model: "upscale-photo", image: "https://example.com/a.png" } })).toBe("Give the picture to upscale.");
  });
});
