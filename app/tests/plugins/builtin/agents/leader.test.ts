import { afterEach, expect, it, vi } from "vitest";
import { registerWorker } from "../../../../src/agents/dispatch";
import { removeOwnSource, saveOwnSource, setAiEnabled } from "../../../../src/core/ai";
import { leader } from "../../../../src/plugins/builtin/agents/leader";
import type { BotContext, BotMessage } from "../../../../src/plugins/types";

const undo: (() => unknown)[] = [];
afterEach(async () => {
  for (const step of undo.splice(0)) await step();
  setAiEnabled(false);
  vi.unstubAllGlobals();
});

it("posts its helpers' reports and a way to undo them when the model can't check them", async () => {
  const plan = { tasks: [{ title: "Report", channel: "notes", instruction: "Write it." }, { title: "Board", channel: "todo", instruction: "Make it." }] };
  const answers = [
    Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(plan) } }], usage: { prompt_tokens: 100, completion_tokens: 50 } }),
    Response.json({ error: { type: "exceed_context_size_error", n_prompt_tokens: 9000, n_ctx: 8000 } }, { status: 400 }),
  ];
  vi.stubGlobal("fetch", vi.fn(async (url: string) => (url.includes("/props") ? Response.json({ total_slots: 1, default_generation_settings: { n_ctx: 8000 } })
    : url.endsWith("/v1/models") ? Response.json({ data: [{ id: "small" }] }) : answers.shift()!)));
  setAiEnabled(true);
  saveOwnSource({ id: "a", label: "A", kind: "openai", url: "http://leads" });
  undo.push(() => removeOwnSource("a"), registerWorker(21, async () => ({ ok: true, report: "Wrote the page." })), registerWorker(22, async () => ({ ok: false, report: "No board." })));

  const posts: { text: string; buttons?: { command: string }[] }[] = [];
  const helper = (id: number) => ({ id, user_id: id, type: "agent", nickname: `Helper ${id}`, config: JSON.stringify({ _parent: 9 }) });
  const context = {
    workspaceId: "w", userId: 7, bot: { id: 9, type: "leader", nickname: "Boss", config: { model: "small", approve: false } },
    api: { read: async (table: string) => (table === "bots_bots" ? [helper(21), helper(22)] : []), call: async () => ({}) },
    channels: async () => [{ id: 1, name: "general", type: "chat" }, { id: 2, name: "notes", type: "docs" }, { id: 3, name: "todo", type: "tasks" }],
    member: (id: number) => ({ displayName: `Member ${id}` }), granted: () => false, can: () => false, log: async () => {}, renameBot: async () => {},
    post: async (_channel: number, text: string, options: object) => posts.push({ text, ...options }),
  } as unknown as BotContext;
  (context as { forMember: unknown }).forMember = () => context;

  await leader.mention!(context, { id: 5, channelId: 1, threadId: null, authorId: 7, body: "" } as BotMessage, "write the report and make the board");
  expect(posts.at(-1)).toMatchObject({ buttons: [{ command: "/undo" }] });
  expect(posts.at(-1)!.text).toMatch(/^<@7> I could not check these reports: The request \(9000 tokens\) is longer/);
  expect(posts.at(-1)!.text).toContain("- Report (Member 21): Wrote the page.\n- Board (Member 22) FAILED: No board.");
});
