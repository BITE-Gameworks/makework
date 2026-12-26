// The connector's generic tools (agents/connectorApi.ts) against real plugins: an agent finds a function by describing
// the plugin and calls it, within the bot's permissions.
import { describe, expect, it } from "vitest";
import { ApiClient } from "../../src/api/client";
import { connectorApiTools } from "../../src/agents/connectorApi";
import { MockTransport } from "../../src/mock/transport";
import type { BotContext } from "../../src/plugins/types";
import { MockBackend } from "../../src/system/backend";
import { tasks } from "../../src/system/tasks";
import { channels } from "../../src/system/channels";
import bookmarks from "../../src/plugins/builtin/bookmarks/manifest.json";
import { declaredManifestFromRow, declaredPlugin, resolveDeclared } from "../../src/system/declared";
import type { ClientPlugin } from "../../src/plugins/types";
import manifest from "../../src/plugins/builtin/objects/manifest.json";

function setup(granted: string[]) {
  const backend = new MockBackend({ userId: 7 });
  backend.load(tasks);
  backend.load(channels);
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
  return { api, backend, run };
}

describe("connector API tools", () => {
  it("picks up a plugin registered after the first description", async () => {
    const { api, backend, run } = setup(["read:bookmarks", "write:bookmarks"]);
    expect(await run("api_plugins", {})).not.toContain("bookmarks");
    const manifest = JSON.stringify(resolveDeclared({ manifest: bookmarks } as unknown as ClientPlugin));
    backend.load(declaredPlugin(declaredManifestFromRow({ manifest })!));
    await api.plugin("channels").call("add-plugin", { plugin_id: bookmarks.id, version: bookmarks.version, manifest, package: "mwc:test" });
    expect(await run("api_plugins", {})).toContain("bookmarks (read, change)");
    const table = "makework_bookmarks_items";
    expect(await run("api_describe", { plugin: "bookmarks" })).toContain(table);
    await run("api_call", { plugin: "bookmarks", function: "insert", args: { table, values: { channel_id: 3, title: "Guide" } } });
    expect(await run("api_read", { plugin: "bookmarks", table })).toContain("Guide");
  });

  it("sets an issue's status through the tasks plugin's data functions", async () => {
    const { api, run } = setup(["read:tasks", "write:tasks"]);
    const id = await api.plugin("tasks").insert("tasks_tasks", { channel_id: 4, title: "Crash on start", kind: "issue", status: "triage" });
    expect(await run("api_plugins", {})).toMatch(/^- tasks \(read, change\)/);
    expect(await run("api_describe", { plugin: "tasks" })).toMatch(/- update\(/);
    await run("api_call", { plugin: "tasks", function: "update", args: { table: "tasks_tasks", values: { status: "needs_testing" }, where: { id } } });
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
    await expect(run("api_call", { plugin: "tasks", function: "update", args: {} })).rejects.toThrow(/needs write:tasks/);
    await expect(run("api_describe", { plugin: "chat" })).rejects.toThrow(/workspace has no plugin 'chat'/);
    await expect(run("api_describe", { plugin: "objects" })).rejects.toThrow(/lacks both read:objects and write:objects/);
    await expect(setup(["write:tasks"]).run("api_read", { plugin: "tasks", table: "tasks_tasks" })).rejects.toThrow(/needs read:tasks/);
  });
});
