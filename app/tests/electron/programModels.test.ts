// Other programs' way to the models (electron/programModels.js): who gets in, chats passed on to a model's own server as
// they are, answers from a workspace as a stream, and stopping.
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createProgramModels } from "../../electron/programModels.js";
import type { ProgramAnswer, ProgramRequest } from "../../src/core/desktopTypes";

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()));

const message = { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "read", arguments: "{}" } }] };
const completion = { message, finish_reason: "tool_calls", usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } };

async function open(answer: (request: ProgramRequest) => Promise<ProgramAnswer> | ProgramAnswer) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "mw-programs-"));
  const file = path.join(dir, "sub", "program-models.json");
  const ask = vi.fn(async (request: ProgramRequest) => answer(request));
  const models = createProgramModels({ file, port: 0, ask });
  cleanups.push(() => { models.close(); rmSync(dir, { recursive: true, force: true }); });
  const { url, token } = (await models.allow(true))!;
  const call = (route: string, body?: unknown, headers: Record<string, string> = {}, signal?: AbortSignal) =>
    fetch(`${url}${route}`, { method: body ? "POST" : "GET", headers: { Authorization: `Bearer ${token}`, ...headers }, body: body ? JSON.stringify(body) : undefined, signal });
  return { models, file, ask, url, token, call };
}

async function modelServer(handle: http.RequestListener) {
  const server = http.createServer(handle).listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  cleanups.push(() => { server.close(); server.closeAllConnections(); });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const chat = { model: "m", messages: [{ role: "user", content: "hi" }], tools: [{ type: "function" }] };
const events = (text: string) => text.split("\n\n").filter((part) => part.startsWith("data: {")).map((part) => JSON.parse(part.slice(6)));

describe("models for other programs", () => {
  it("lets in only programs with the token, and never a web page", async () => {
    const { ask, call } = await open(() => ({ models: ["m"] }));
    expect((await call("/models", undefined, { Authorization: "Bearer wrong" })).status).toBe(401);
    expect((await call("/models", undefined, { Origin: "https://evil.example" })).status).toBe(403);
    expect((await call("/embeddings", chat)).status).toBe(404);
    expect(ask).not.toHaveBeenCalled();
    expect(await (await call("/models")).json()).toEqual({ object: "list", data: [{ id: "m", object: "model", owned_by: "makework" }] });
  });

  it("goes on after a restart with the same token, and turning it off makes that useless", async () => {
    const { models, file, token, call } = await open(() => ({ models: [] }));
    const again = createProgramModels({ file, port: 0, ask: async () => ({ models: [] }) });
    cleanups.push(() => again.close());
    expect((await again.resume())!.token).toBe(token);
    expect(await models.allow(false)).toBeNull();
    expect(existsSync(file)).toBe(false);
    await expect(call("/models")).rejects.toThrow();
    expect((await models.allow(true))!.token).not.toBe(token);
    const never = createProgramModels({ file: `${file}.none`, port: 0, ask: async () => ({}) });
    expect(await never.resume()).toBeNull();
  });

  it("passes a chat on to the model's own server as it is, and its answer back as it is written", async () => {
    let got: { key?: string; body?: Record<string, unknown> } = {};
    let finish = () => {};
    const url = await modelServer(async (request, response) => {
      let text = "";
      for await (const chunk of request) text += chunk;
      got = { key: request.headers.authorization, body: JSON.parse(text) };
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      response.write("data: one\n\n");
      finish = () => response.end("data: two\n\n");
    });
    const { call } = await open(() => ({ server: { url, key: "secret", model: "real" } }));
    const reader = (await call("/chat/completions", { ...chat, stream: true, top_k: 5 })).body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("data: one\n\n");
    finish();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("data: two\n\n");
    expect(got).toEqual({ key: "Bearer secret", body: { ...chat, model: "real", stream: true, top_k: 5 } });
  });

  it("gives an answer from a workspace with its tool calls, whole or as a stream", async () => {
    const { ask, call } = await open(() => ({ completion }));
    expect(await (await call("/chat/completions", chat)).json()).toMatchObject({
      object: "chat.completion", model: "m", choices: [{ index: 0, message, finish_reason: "tool_calls" }], usage: { total_tokens: 5 },
    });
    expect(ask).toHaveBeenCalledWith({ do: "chat", id: expect.any(String), model: "m", body: chat });
    const text = await (await call("/chat/completions", { ...chat, stream: true, stream_options: { include_usage: true } })).text();
    expect(events(text)).toMatchObject([
      { choices: [{ delta: { role: "assistant", tool_calls: [{ index: 0, id: "c1" }] }, finish_reason: null }] },
      { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
      { choices: [], usage: { total_tokens: 5 } },
    ]);
    expect(text.endsWith("data: [DONE]\n\n")).toBe(true);
  });

  it("says what went wrong", async () => {
    const { call } = await open((request) => {
      if (request.do === "chat" && request.model === "none") return { error: { status: 503, message: "No AI source offers none now." } };
      if (request.do === "chat" && request.model === "down") return { server: { url: "http://127.0.0.1:1", key: null, model: "x" } };
      throw new Error("MakeWork's window is closed.");
    });
    const failed = async (body: unknown) => {
      const response = await call("/chat/completions", body);
      return [response.status, (await response.json()).error.message];
    };
    expect(await failed({ ...chat, model: "none", stream: true })).toEqual([503, "No AI source offers none now."]);
    expect(await failed(chat)).toEqual([503, "MakeWork's window is closed."]);
    expect(await failed({ ...chat, model: "down" })).toEqual([502, expect.stringMatching(/can't be reached/)]);
    expect((await fetch((await open(() => ({}))).url.replace("/v1", "/v1/chat/completions"), { method: "POST" })).status).toBe(401);
  });

  it("stops a request its program gave up on", async () => {
    let answered = () => {};
    const { ask, call } = await open((request) => (request.do === "chat" ? new Promise((resolve) => (answered = () => resolve({ completion }))) : {}));
    const stop = new AbortController();
    const asked = call("/chat/completions", chat, {}, stop.signal).catch(() => "stopped");
    await vi.waitFor(() => expect(ask).toHaveBeenCalledOnce());
    stop.abort();
    expect(await asked).toBe("stopped");
    await vi.waitFor(() => expect(ask).toHaveBeenLastCalledWith({ do: "stop", id: (ask.mock.calls[0][0] as { id: string }).id }));
    answered();
  });
});
