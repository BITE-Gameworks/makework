// The connector's generic tools (agents/connectorApi.ts) against the real tasks plugin: an agent finds a function by
// describing the plugin and calls it, within the bot's permissions.
import { describe, expect, it } from "vitest";
import { ApiClient } from "../../src/api/client";
import { connectorApiTools } from "../../src/agents/connectorApi";
import { MockTransport } from "../../src/mock/transport";
import type { BotContext } from "../../src/plugins/types";
import { MockBackend } from "../../src/system/backend";
import { tasks } from "../../src/system/tasks";
import { declaredManifestFromRow, declaredPlugin, resolveDeclared } from "../../src/system/declared";
import type { ClientPlugin } from "../../src/plugins/types";
import manifest from "../../src/plugins/builtin/objects/manifest.json";

function setup(granted: string[]) {
  const backend = new MockBackend({ userId: 7 });
  backend.load(tasks);
  backend.load(declaredPlugin(declaredManifestFromRow({ manifest: JSON.stringify(resolveDeclared({ manifest } as unknown as ClientPlugin)) })!));
  const api = new ApiClient(new MockTransport(backend));
  const context = {
    workspaceId: "w", bot: { id: 1, nickname: "Bot" },
    granted: (p: string) => granted.includes(p),
    describe: () => api.describe(),
    read: async (plugin: string, table: string, where?: Record<string, never>) => api.plugin(plugin).read(table, where),
    write: (plugin: string) => api.plugin(plugin),
  } as unknown as BotContext;
  const run = (name: string, args: Record<string, unknown>) => connectorApiTools.find((t) => t.name === name)!.run(context, args);
  return { api, run };
}

describe("connector API tools", () => {
  it("sets an issue's status through the tasks plugin's own function", async () => {
    const { api, run } = setup(["read:tasks", "write:tasks"]);
    const { id } = await api.plugin("tasks").call<{ id: number }>("add-task", { channel_id: 4, title: "Crash on start", kind: "issue" });
    expect(await run("api_plugins", {})).toMatch(/^- tasks \(read, change\)/);
    expect(await run("api_describe", { plugin: "tasks" })).toMatch(/- set-status\(.*status: string.*\): Sets an issue's status/);
    await run("api_call", { plugin: "tasks", function: "set-status", args: { task_id: id, status: "needs_testing" } });
    const [issue] = await api.plugin("tasks").read("tasks_tasks", { id });
    expect(issue.status).toBe("needs_testing");
    expect(await run("api_read", { plugin: "tasks", table: "tasks_tasks", where: { id } })).toMatch(/"status":"needs_testing"/);
  });

  it("takes the table, values and where of the data functions", async () => {
    const { api, run } = setup(["read:objects", "write:objects"]);
    const objects = api.plugin("objects");
    const type = await objects.insert("makework_objects_types", { channel_id: 3, name: "Item" });
    const first = JSON.parse(await run("api_call", { plugin: "objects", function: "insert", args: { table: "makework_objects_objects", values: { channel_id: 3, type_id: type, name: "Sword", key: "sword" } } }));
    await run("api_call", { plugin: "objects", function: "update", args: { table: "makework_objects_objects", values: { name: "Long sword" }, where: { id: first.id } } });
    expect((await objects.read("makework_objects_objects", { id: first.id }))[0].name).toBe("Long sword");
    await expect(run("api_call", { plugin: "objects", function: "delete", args: { table: "makework_objects_objects" } })).rejects.toThrow(/where/);
    expect(await run("api_call", { plugin: "objects", function: "delete", args: { table: "makework_objects_objects", where: { id: first.id } } })).toBe('{"deleted":1}');
  });

  it("keeps to the bot's permissions", async () => {
    const { run } = setup(["read:tasks"]);
    await expect(run("api_call", { plugin: "tasks", function: "set-status", args: {} })).rejects.toThrow(/needs write:tasks/);
    await expect(run("api_describe", { plugin: "chat" })).rejects.toThrow(/No plugin 'chat' this bot may use/);
  });
});
