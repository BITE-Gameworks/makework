import { expect, it, vi } from "vitest";
import { serveConnector } from "../../src/agents/connector";
import { useAgentSource } from "../../src/agents/source";
import { ApiClient } from "../../src/api/client";
import * as workspaces from "../../src/core/workspaces";
import { MockTransport } from "../../src/mock/transport";
import { bookmarksSkills } from "../../src/plugins/builtin/bookmarks/agentSkills";
import type { BotContext } from "../../src/plugins/types";
import { channels } from "../../src/system/channels";

const connector = vi.hoisted(() => ({
  onRequest: vi.fn(), serve: vi.fn(async () => {}), refresh: vi.fn(async () => {}), stop: async () => {},
}));
vi.mock("../../src/core/desktop", () => ({ desktop: { connector } }));

it("refreshes a running Coder's tools and instructions after a channel is added or removed", async () => {
  const transport = new MockTransport();
  transport.backend.load(channels);
  const api = new ApiClient(transport);
  const client = api.plugin("channels");
  const { id: category_id } = await client.call<{ id: number }>("add-category", { name: "Text" });
  vi.spyOn(workspaces, "workspaceApi").mockReturnValue(api);
  useAgentSource({ skills: () => bookmarksSkills, indexer: () => undefined, mentions: () => undefined });
  const context = {
    workspaceId: "w", bot: { id: 7, config: {}, nickname: "Coder" }, api: api.plugin("bots"),
    member: () => ({ displayName: "Sam", username: "sam" }), channels: () => client.read("channels_channels"),
    granted: (permission: string) => permission.endsWith(":bookmarks"),
  } as unknown as BotContext;
  vi.useFakeTimers();
  const stop = serveConnector(context);
  try {
    const request = connector.onRequest.mock.calls[0][0];
    const tools = async () => (await request("w", "list", { coderId: 7 })).tools.map((t: { name: string }) => t.name);
    expect(await tools()).not.toContain("bookmarks_add");
    const before = await api.describe();
    expect(await api.describe()).toBe(before);
    const { id } = await client.call<{ id: number }>("add-channel", { category_id, name: "links", type: "bookmarks" });
    expect(await api.describe()).not.toBe(before);
    await vi.runOnlyPendingTimersAsync();
    expect(connector.refresh).toHaveBeenCalledWith("w", expect.stringContaining("links (bookmarks)"));
    expect(await tools()).toContain("bookmarks_add");
    await client.call("delete-channel", { channel_id: id });
    await vi.runOnlyPendingTimersAsync();
    expect(connector.refresh).toHaveBeenLastCalledWith("w", expect.stringContaining("Channels: none"));
    expect(await tools()).not.toContain("bookmarks_add");
    expect(connector.serve).toHaveBeenCalledOnce();
  } finally {
    stop();
    api.close();
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});
