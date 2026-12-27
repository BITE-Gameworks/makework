import { afterEach, expect, it, vi } from "vitest";
import { ApiClient } from "../../src/api/client";
import { followBots, startBots, stopBots } from "../../src/core/bots";
import { botDeviceId } from "../../src/core/botHosts";
import { isRegisteredBot } from "../../src/core/botStatus";
import { addWorkspace, workspaces } from "../../src/core/workspaces";
import { MockTransport } from "../../src/mock/transport";
import { registerBuiltIn } from "../../src/plugins/registry";
import type { BotContext } from "../../src/plugins/types";
import { MockBackend } from "../../src/system/backend";
import { bots } from "../../src/system/bots";
import { channels } from "../../src/system/channels";
import { members } from "../../src/system/members";

afterEach(() => stopBots("w"));

it("restarts a running bot for a changed setting, except one that it takes while it runs", async () => {
  const started: BotContext[] = [];
  const stopped = vi.fn();
  registerBuiltIn({
    manifest: { id: "test.live", name: "Live", version: "1" },
    bots: {
      "live-test": {
        label: "Live",
        settings: { limit: { label: "Limit", type: "number", live: true }, tone: { label: "Tone", type: "text" } },
        start: (context) => {
          started.push(context);
          return stopped;
        },
      },
    },
  });
  const backend = new MockBackend({ userId: 7 });
  for (const plugin of [bots, members]) backend.load(plugin);
  const api = new ApiClient(new MockTransport(backend));
  const { id } = await api.plugin("bots").call<{ id: number }>("create", { user_id: 90, type: "live-test", nickname: "Scout", config: '{"tone":"kind"}' });
  await api.plugin("bots").call("set-status", { id, status: "enabled" });
  const change = (config: object) => api.plugin("bots").call("update", { id, config: JSON.stringify(config) });
  startBots("w", api);
  await vi.waitFor(() => expect(started).toHaveLength(1));

  await change({ tone: "kind", limit: 5 });
  await vi.waitFor(() => expect(started[0].bot.config).toEqual({ tone: "kind", limit: 5 }));
  await change({ tone: "kind" });
  await vi.waitFor(() => expect(started[0].bot.config).toEqual({ tone: "kind" }));
  expect(stopped).not.toHaveBeenCalled();

  await change({ tone: "short", limit: 9 });
  await vi.waitFor(() => expect(started).toHaveLength(2));
  expect(stopped).toHaveBeenCalledOnce();
  expect(started[1].bot.config).toEqual({ tone: "short", limit: 9 });
});

function counting(id: string, started: BotContext[], stopped = () => {}) {
  registerBuiltIn({
    manifest: { id: `test.${id}`, name: id, version: "1" },
    bots: { [id]: { label: id, permissions: ["read:channels", "write:channels"], start: (context) => { started.push(context); return stopped; } } },
  });
  const backend = new MockBackend({ userId: 7 });
  for (const plugin of [bots, members, channels]) backend.load(plugin);
  return new ApiClient(new MockTransport(backend));
}

it("knows the bots in a view window without running them, so they can be mentioned", async () => {
  const started: BotContext[] = [];
  const api = counting("follow-test", started);
  await api.plugin("bots").call("create", { user_id: 91, type: "follow-test", nickname: "Scout" });
  followBots("w", api);
  await vi.waitFor(() => expect(isRegisteredBot(91)).toBe(true));
  await api.plugin("bots").call("create", { user_id: 92, type: "follow-test", nickname: "Later" });
  await vi.waitFor(() => expect(isRegisteredBot(92)).toBe(true));
  expect(started).toHaveLength(0);
});

it("runs a bot kept to one device only there", async () => {
  const started: BotContext[] = [];
  const stopped = vi.fn();
  const api = counting("device-test", started, stopped);
  const { id } = await api.plugin("bots").call<{ id: number }>("create", { user_id: 93, type: "device-test", nickname: "Scout", config: JSON.stringify({ _device: botDeviceId() }) });
  startBots("w", api);
  await vi.waitFor(() => expect(started).toHaveLength(1));
  await api.plugin("bots").call("update", { id, config: JSON.stringify({ _device: "another" }) });
  await vi.waitFor(() => expect(stopped).toHaveBeenCalledOnce());
  expect(started).toHaveLength(1);
});

it("keeps a bot limited to categories out of the other ones", async () => {
  const started: BotContext[] = [];
  const api = counting("limit-test", started);
  const client = api.plugin("channels");
  const add = async (name: string) => {
    const { id: category_id } = await client.call<{ id: number }>("add-category", { name });
    const { id } = await client.call<{ id: number }>("add-channel", { category_id, name: `${name}-chat`, type: "chat" });
    return { category_id, id };
  };
  const art = await add("art");
  const secret = await add("secret");
  await api.plugin("bots").call("create", {
    user_id: 94, type: "limit-test", nickname: "Scout",
    config: JSON.stringify({ categories: [art.category_id], _permissions: ["read:channels", "write:channels"] }),
  });
  addWorkspace("w", api);
  await vi.waitFor(() => { expect(started).toHaveLength(1); expect(workspaces.byId.w.allChannels).toHaveLength(2); });
  const [bot] = started;
  expect((await bot.channels()).map((c) => c.name)).toEqual(["art-chat"]);
  expect(await bot.channel(secret.id)).toBeNull();
  expect(bot.inChannel(secret.id)).toBe(false);
  await expect(bot.write("channels").call("rename-channel", { channel_id: secret.id, name: "x" })).rejects.toThrow(/limited to other categories/);
  await expect(bot.write("channels").call("add-channel", { category_id: secret.category_id, name: "x", type: "chat" })).rejects.toThrow(/limited to other categories/);
  await expect(bot.forMember(7).write("channels").call("delete-category", { category_id: secret.category_id })).rejects.toThrow(/limited to other categories/);
});
