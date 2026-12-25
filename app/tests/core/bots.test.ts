import { afterEach, expect, it, vi } from "vitest";
import { ApiClient } from "../../src/api/client";
import { startBots, stopBots } from "../../src/core/bots";
import { MockTransport } from "../../src/mock/transport";
import { registerBuiltIn } from "../../src/plugins/registry";
import type { BotContext } from "../../src/plugins/types";
import { MockBackend } from "../../src/system/backend";
import { bots } from "../../src/system/bots";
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
