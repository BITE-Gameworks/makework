import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient, type PluginClient } from "../../../../src/api/client";
import { MockTransport } from "../../../../src/mock/transport";
import { MockBackend } from "../../../../src/system/backend";
import { declaredManifestFromRow, declaredPlugin, resolveDeclared } from "../../../../src/system/declared";
import type { BotContext, ClientPlugin, ServiceInit, ServiceReply } from "../../../../src/plugins/types";
import manifest from "../../../../src/plugins/builtin/socials/manifest.json";
import { socialsBot } from "../../../../src/plugins/builtin/socials/bot";
import { addAccount, emptyDraft, markPosted, requestPost, savePost, sendReply, setAlerts, type Draft } from "../../../../src/plugins/builtin/socials/data";
import { loadSocials, readWith, stateOf, tables } from "../../../../src/plugins/builtin/socials/model";

const member = 1;
const outsider = 2;
const bot = 90;
const channel = 5;
const credential = 77;
// Rows are always added as the signed-in member here, so tests take the right away instead of writing as someone else.
let allowed = true;
const mayUse = (credentialId: number, userId: number) => allowed && credentialId === credential && userId === member;

const json = (body: unknown, status = 200): ServiceReply => ({ status, headers: {}, body: JSON.stringify(body) });
let api: PluginClient;
let calls: { url: string; init?: ServiceInit }[];
let status: () => ServiceReply | Promise<ServiceReply>;
let notifications: unknown[];
let notes: Map<string, string>;
let timeline: unknown[];
let told: [number, string][];
let stop: (() => void) | undefined;

const platform = async (url: string, init?: ServiceInit): Promise<ServiceReply> => {
  calls.push({ url, init });
  if (url.endsWith("/api/v1/statuses")) return status();
  if (url.includes("verify_credentials")) return json({ id: "9", username: "studio", display_name: "Studio", url: "https://social.test/@studio", followers_count: 12 });
  if (url.includes("/api/v1/notifications")) return json(notifications);
  if (url.includes("/api/v1/accounts/9/statuses")) return json(timeline);
  if (url.includes("/api/v1/statuses/")) return json({ id: "100", favourites_count: 3, replies_count: 1, reblogs_count: 2 });
  return json({});
};
const posted = () => calls.filter((c) => c.url.endsWith("/api/v1/statuses"));

function context(): BotContext {
  return {
    bot: { id: bot, config: {} }, write: () => api, read: (_plugin: string, table: string, where = {}) => api.read(table, where), log: async () => {}, workspaceId: "ws", channel: async (id: number) => ({ id, name: "chat", type: "chat" }), post: async (to: number, text: string) => told.push([to, text]),
    onEvent: (_plugin: string, handler: (event: never) => void) => api.onEvent((e) => handler(e as never)),
    member: (id: number) => ({ id, bot: id === bot }),
    services: {
      available: () => true, request: platform, mayUse, file: async () => null,
      credential: async (id: number) => (id === credential ? JSON.stringify({ server: "https://social.test", access: "t" }) : null),
      session: { get: async () => null, set: async () => {} }, notes: { get: (key: string) => notes.get(key) ?? null, set: (key: string, value: string) => notes.set(key, value) },
    },
  } as unknown as BotContext;
}
const run = async (ms = 1500) => {
  stop ??= socialsBot.start!(context()) as () => void;
  // Hashing answers from another thread: real time has to pass between the steps.
  const step = Math.max(250, ms / 40);
  for (let i = 0; i < ms; i += step) {
    await vi.advanceTimersByTimeAsync(step);
    await sleep(3);
  }
};
const socials = () => loadSocials(readWith(api), channel, mayUse);
const account = (over = {}) => addAccount(api, channel, {
  platform: "mastodon", handle: "studio@social.test", name: "Studio", url: "", remoteId: "9", config: { server: "https://social.test" }, credentialId: credential, botId: bot, followers: null, ...over,
});
async function write(accountId: number, who = member, over: Partial<Draft> = {}) {
  const id = await savePost(api, channel, who, { ...emptyDraft([{ accountId, text: null, options: {} }]), text: "Hello", ...over });
  const all = await socials();
  const post = all.posts.find((p) => p.id === id)!;
  await requestPost(api, channel, who, post, post.targets, all.accounts, mayUse);
  return id;
}
const target = async (id: number) => (await socials()).posts.find((p) => p.id === id)!.targets[0];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: new Date("2026-12-29T12:00:00Z") });
  const backend = new MockBackend();
  backend.load(declaredPlugin(declaredManifestFromRow({ manifest: JSON.stringify(resolveDeclared({ manifest } as unknown as ClientPlugin)) })!));
  api = new ApiClient(new MockTransport(backend)).plugin("socials");
  // Enough of a browser's for the markup used here.
  vi.stubGlobal("DOMParser", class { parseFromString(html: string) { return { body: { textContent: html.replace(/<[^>]+>/g, "") } }; } });
  calls = [];
  notifications = [];
  notes = new Map();
  timeline = [];
  told = [];
  allowed = true;
  status = () => json({ id: "100", url: "https://social.test/@studio/100" });
});
afterEach(() => {
  stop?.();
  stop = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the socials bot", () => {
  it("sends an approved post once and keeps its link", async () => {
    const id = await write(await account());
    await run(65_000);
    expect(posted()).toHaveLength(1);
    expect(await target(id)).toMatchObject({ status: "sent", remoteId: "100", url: "https://social.test/@studio/100" });
  });

  it("leaves a post alone until someone who may use the account approves it", async () => {
    const id = await write(await account(), outsider);
    const all = await socials();
    expect(stateOf(all.posts[0], all.accounts, Date.now())).toBe("approval");
    await requestPost(api, channel, member, all.posts[0], all.posts[0].targets, all.accounts, mayUse);
    // An approval counts only while its member may use the account.
    allowed = false;
    await run();
    expect(posted()).toHaveLength(0);
    allowed = true;
    await requestPost(api, channel, member, all.posts[0], all.posts[0].targets, all.accounts, mayUse);
    await run();
    expect((await target(id)).status).toBe("sent");
  });

  it("needs a new approval once the text changed", async () => {
    const accountId = await account();
    const id = await write(accountId, member, { scheduledAt: "2026-12-29T12:01:00.000Z" });
    await api.update(tables.posts, { text: "Something else" }, { id });
    await run(90_000);
    expect(posted()).toHaveLength(0);
    expect((await target(id)).approval).toBeNull();
  });

  it("waits for the time of a scheduled post", async () => {
    const id = await write(await account(), member, { scheduledAt: "2026-12-29T12:02:00.000Z" });
    await run(60_000);
    expect(posted()).toHaveLength(0);
    await run(100_000);
    expect((await target(id)).status).toBe("sent");
  });

  it("doesn't send a post whose time passed long ago", async () => {
    const id = await write(await account(), member, { scheduledAt: "2026-12-29T12:02:00.000Z" });
    vi.setSystemTime(new Date("2026-12-30T12:00:00Z"));
    await run();
    expect(posted()).toHaveLength(0);
    expect(await target(id)).toMatchObject({ status: "failed" });
  });

  it("says a refused post failed, and sends it again only when asked", async () => {
    status = () => json({ error: "Text can't be blank" }, 422);
    const id = await write(await account());
    await run();
    expect(await target(id)).toMatchObject({ status: "failed", error: "Text can't be blank" });
    status = () => json({ id: "101", url: "https://social.test/101" });
    await run(60_000);
    expect(posted()).toHaveLength(1);
    const all = await socials();
    await requestPost(api, channel, member, all.posts[0], all.posts[0].targets, all.accounts, mayUse);
    await run();
    expect((await target(id)).status).toBe("sent");
  });

  it("never repeats a post that may be out, even when its status is set back", async () => {
    status = () => { throw new Error("The connection was lost."); };
    const id = await write(await account());
    await run();
    expect((await target(id)).status).toBe("unsure");
    await api.update(tables.targets, { status: "waiting" }, { id: (await target(id)).id });
    await run(400_000);
    expect(posted()).toHaveLength(1);
  });

  it("marks a send that broke off with the app as unsure", async () => {
    const id = await write(await account());
    await api.update(tables.targets, { status: "sending" }, { id: (await target(id)).id });
    await run();
    expect(posted()).toHaveLength(0);
    expect((await target(id)).status).toBe("unsure");
  });

  it("leaves accounts posted to by hand to people", async () => {
    const id = await write(await account({ platform: "x", handle: "studio", remoteId: "", credentialId: null, botId: null }));
    await run();
    expect(calls).toHaveLength(0);
    const all = await socials();
    expect(stateOf(all.posts[0], all.accounts, Date.now())).toBe("hand");
    await expect(markPosted(api, await target(id), "javascript:alert(1)")).rejects.toThrow(/web address/);
    await markPosted(api, await target(id), "https://x.com/studio/status/1");
    expect((await target(id)).status).toBe("sent");
  });

  it("brings in mentions once, without private ones, and replies from the same account", async () => {
    const mention = (id: string, visibility: string) => ({
      id, type: "mention", created_at: "2026-12-29T11:00:00Z", account: { display_name: "Ann", username: "ann", acct: "ann@else.test" },
      status: { id: `s${id}`, content: "<p>Hi <b>you</b></p>", url: "https://else.test/1", visibility, in_reply_to_id: null },
    });
    notifications = [mention("2", "direct"), mention("1", "public")];
    await account();
    await run(300_000);
    const { accounts, messages } = await socials();
    expect(accounts[0].error).toBe("");
    expect(messages.map((m) => [m.fromName, m.text])).toEqual([["Ann", "Hi you"]]);
    allowed = false;
    await sendReply(api, channel, member, messages[0], "Not allowed");
    await run();
    allowed = true;
    await sendReply(api, channel, member, messages[0], "Thanks!");
    await run();
    expect(posted()).toHaveLength(1);
    expect(new URLSearchParams(String(posted()[0].init!.body)).get("status")).toBe("@ann@else.test Thanks!");
    expect((await socials()).messages[0].replies.map((r) => r.status)).toEqual(["failed", "sent"]);
  });

  it("keeps numbers per post and per day", async () => {
    await write(await account());
    await run();
    await run(4 * 3600_000);
    const all = await socials();
    expect(all.posts[0].targets[0]).toMatchObject({ likes: 3, replies: 1, shares: 2, views: null });
    expect(all.days).toHaveLength(1);
    expect(all.days[0]).toMatchObject({ day: "2026-12-29", followers: 12, likes: 3 });
  });

  it("keeps posts made elsewhere, once, and not those made here", async () => {
    timeline = [{ id: "100", content: "", created_at: "2026-12-28T10:00:00Z", favourites_count: 3 }, { id: "55", content: "", url: "https://social.test/55", created_at: "2026-12-20T10:00:00Z", favourites_count: 8 }];
    await write(await account());
    await run();
    await run(4 * 3600_000);
    await run(4 * 3600_000);
    const all = await socials();
    expect(all.seen).toMatchObject([{ remoteId: "55", likes: 8 }]);
    expect(all.days[0].likes).toBe(11);
  });

  it("tells in chat what needs a person, once, and nothing from before", async () => {
    const id = await account();
    await write(id);
    allowed = false;
    await setAlerts(api, channel, { botId: bot, chatId: 44, kinds: ["problem", "approval"], mention: [member] });
    await run();
    expect(told).toEqual([]);
    allowed = true;
    status = () => json({ error: "No" }, 422);
    await write(id);
    await run(90_000);
    await run(90_000);
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject([44, expect.stringContaining("<@1>")]);
  });
});
