// Workspaces taking a newer package of a built-in they keep as a declared plugin.
import { describe, expect, it } from "vitest";
import { strToU8, zipSync } from "fflate";
import { validateWorkspacePluginUpdate } from "../../src/plugins/registry";
import type { ClientPlugin, PluginManifest } from "../../src/plugins/types";
import { parseDeclared, resolveDeclared } from "../../src/system/declared";
import design from "../../src/plugins/builtin/design/manifest.json";
import diagram from "../../src/plugins/builtin/diagram/manifest.json";
import docs from "../../src/plugins/builtin/docs/manifest.json";
import sheets from "../../src/plugins/builtin/sheets/manifest.json";
import tasks from "../../src/plugins/builtin/tasks/manifest.json";

const packageOf = (manifest: object) => zipSync({ "manifest.json": strToU8(JSON.stringify(manifest)), "client.js": strToU8("export default {}") });
const declaredOf = (manifest: unknown) => resolveDeclared({ manifest: manifest as PluginManifest } as ClientPlugin);

describe("updating a workspace's built-in plugins", () => {
  for (const [id, manifest] of Object.entries({ docs, design, diagram, sheets, tasks }))
    it(`takes a newer ${id}`, () => {
      const next = validateWorkspacePluginUpdate(packageOf({ ...manifest, version: "9.0.0" }), id, manifest.version, declaredOf(manifest));
      expect(next.version).toBe("9.0.0");
      expect(parseDeclared(next.manifest).name).toBe(id);
    });

  it("adds the table a board's connection is kept in to an older Tasks", () => {
    const { tasks_connections: _added, ...tables } = tasks.data.tables;
    const older = declaredOf({ ...tasks, version: "1.0.0", data: { ...tasks.data, tables } });
    const next = validateWorkspacePluginUpdate(packageOf(tasks), "tasks", "1.0.0", older);
    expect(parseDeclared(next.manifest).tables.map((t) => t.name)).toContain("tasks_connections");
  });

  it("refuses another plugin with a built-in's tables, and built-ins that come without a package", () => {
    const posing = { ...docs, id: "evil.docs", version: "9.0.0" };
    expect(() => validateWorkspacePluginUpdate(packageOf(posing), "evil.docs", "1.0.0", declaredOf(docs))).toThrow(/must start with/);
    const chat = { id: "chat", name: "Chat", version: "9.0.0", data: { type: "chat", tables: { chat_x: { columns: { a: "text" } } } } };
    expect(() => validateWorkspacePluginUpdate(packageOf(chat), "chat", "1.0.0", declaredOf(chat))).toThrow(/built-in system plugin/);
  });
});
