import { afterEach, describe, expect, it } from "vitest";
import { ApiClient } from "../../../../src/api/client";
import { beginJob, type Job } from "../../../../src/agents/jobs";
import { MockTransport } from "../../../../src/mock/transport";
import { agent, tokenLimitOf, tokensIn } from "../../../../src/plugins/builtin/agents/agent";
import { leader } from "../../../../src/plugins/builtin/agents/leader";
import type { BotContext } from "../../../../src/plugins/types";
import { MockBackend } from "../../../../src/system/backend";
import { bots } from "../../../../src/system/bots";
import { botConfig } from "../../../../src/core/botConfig";

describe("an agent's token limit", () => {
  const jobs: Job[] = [];
  afterEach(() => jobs.splice(0).forEach((job) => job.end()));

  async function made(config: Record<string, unknown>, manages = true) {
    const backend = new MockBackend();
    backend.load(bots);
    const api = new ApiClient(new MockTransport(backend)).plugin("bots");
    const { id } = await api.call<{ id: number }>("create", { user_id: 90, type: "agent", nickname: "Scout", config: JSON.stringify(config) });
    const context = { bot: { id: 90, type: "agent", nickname: "Scout", config }, api, can: () => manages } as unknown as BotContext;
    const say = (args: string, commands = agent.commands!) => commands.limit!.run(context, { message: { authorId: 7 }, args, words: [], mentioned: [] } as never);
    const saved = async () => botConfig((await api.read("bots_bots", { id }))[0]);
    return { api, context, say, saved };
  }

  it("is the agent's own, else the workspace's, else what a workspace starts with", async () => {
    const { api, context } = await made({});
    expect(await tokenLimitOf(context)).toBe(50_000);
    await api.call("set-default", { key: "tokenCap", value: "300000" });
    expect(await tokenLimitOf(context)).toBe(300_000);
    for (const [own, limit] of [[80_000, 80_000], [0, 0], ["", 300_000], ["no number", 300_000]] as const) {
      context.bot.config.tokenCap = own;
      expect(await tokenLimitOf(context)).toBe(limit);
    }
    delete context.bot.config.tokenCap;
    for (const value of ["0", "none", ""]) {
      await api.call("set-default", { key: "tokenCap", value });
      expect(await tokenLimitOf(context)).toBe(50_000);
    }
  });

  it("is shown and changed in chat, for a leader too", async () => {
    const { say, saved } = await made({ model: "small" });
    expect(await say("")).toBe("A job of mine may use 50,000 tokens, the workspace's limit.");
    const job = beginJob(90, 7, async () => 0);
    jobs.push(job);
    job.add(23_400);
    expect(await say("200k", leader.commands)).toBe("A job of mine may now use 200,000 tokens. The one I am working on has used 23,400.");
    expect(await saved()).toEqual({ model: "small", tokenCap: 200_000 });
    expect(await say("default")).toMatch(/^A job of mine may now use 50,000 tokens, the workspace's limit\./);
    expect(await saved()).toEqual({ model: "small" });
    for (const args of ["0", "off", "-5", "1.5m"]) expect(await say(args)).toMatch(/^Tell me a number of tokens/);
  });

  it("is changed only by members who manage bots", async () => {
    const { say, saved } = await made({}, false);
    expect(await say("200000")).toBe("Only members who manage bots can change that.");
    expect(await saved()).toEqual({});
    expect(await say("")).toMatch(/50,000/);
  });

  it("stays when another setting is changed after it", async () => {
    const { api, context, say, saved } = await made({ persona: "Kind" });
    await say("200000");
    // The running bot's own copy is from before.
    expect(context.bot.config).toEqual({ persona: "Kind" });
    const [row] = await api.read("bots_bots");
    await api.call("update", { id: row.id, config: JSON.stringify({ ...await saved(), persona: "Short" }) });
    await say("300000");
    expect(await saved()).toEqual({ persona: "Short", tokenCap: 300_000 });
  });

  it("reads numbers as people write them", () => {
    expect(["200000", "200,000", "200.000", "1 200 000", "200k", "2M"].map(tokensIn)).toEqual([200_000, 200_000, 200_000, 1_200_000, 200_000, 2_000_000]);
    expect(["", "0", "many", "1.5m", "20,00", "-1"].map(tokensIn)).toEqual([null, null, null, null, null, null]);
  });
});
