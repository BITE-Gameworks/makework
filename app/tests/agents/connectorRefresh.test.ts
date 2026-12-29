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
  useAgentSource({ skills: () => bookmarksSkills, indexer: () => undefined, mentions: () => undefined, references: () => undefined });
  const context = {
    workspaceId: "w", bot: { id: 7, config: {}, nickname: "Coder" }, api: api.plugin("bots"),
    leave: () => {}, userId: 7, member: () => ({ displayName: "Sam", username: "sam" }), channels: () => client.read("channels_channels"),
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
    expect(connector.refresh).toHaveBeenCalledWith("w", expect.stringMatching(/kinds of channels in them:\n- .+: bookmarks/), { 7: expect.stringContaining("tools_list") });
    expect(await tools()).toEqual(expect.arrayContaining(["tools_list", "tool_look", "tool_use"]));
    const call = async (name: string, args: object) => request("w", "call", { coderId: 7, params: { name, arguments: args } });
    expect((await call("tools_list", { kind: "bookmarks" })).content[0].text).toContain("- bookmarks_add(");
    expect((await call("tool_look", { tool: "bookmarks_add", arguments: {} })).content[0].text).toContain("run it with tool_use");
    expect((await call("workspace_info", { category: "all" })).content[0].text).toContain("links (bookmarks)");
    await client.call("delete-channel", { channel_id: id });
    await vi.runOnlyPendingTimersAsync();
    expect(connector.refresh).toHaveBeenLastCalledWith("w", expect.stringContaining("Channels: none"), expect.anything());
    expect(await tools()).not.toContain("tools_list");
    expect(connector.serve).toHaveBeenCalledOnce();
  } finally {
    stop();
    api.close();
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});
