// Objects values and design deletes as a connected agent makes them.
import { describe, expect, it } from "vitest";
import { ApiClient } from "../../src/api/client";
import { allSkills } from "../../src/agents/skills";
import { objectsSkills } from "../../src/plugins/builtin/objects/agentSkills";
import { MockTransport } from "../../src/mock/transport";
import manifest from "../../src/plugins/builtin/objects/manifest.json";
import type { BotContext, ClientPlugin } from "../../src/plugins/types";
import { MockBackend } from "../../src/system/backend";
import { declaredManifestFromRow, declaredPlugin, resolveDeclared } from "../../src/system/declared";
import { design } from "../../src/system/design";
import { addNodes, type NewNode } from "../../src/plugins/builtin/design/data";
import { defaultProps, type NodeKind } from "../../src/plugins/builtin/design/model";
import { installAgentSource } from "./source";

installAgentSource();

const env = { server: { baseUrl: "http://localhost" }, imageSide: 512 };

function setup() {
  const backend = new MockBackend({ userId: 7 });
  backend.load(design);
  backend.load(declaredPlugin(declaredManifestFromRow({ manifest: JSON.stringify(resolveDeclared({ manifest } as unknown as ClientPlugin)) })!));
  const api = new ApiClient(new MockTransport(backend));
  const context = {
    workspaceId: "w", bot: { id: 1, nickname: "Bot" }, mark: () => {}, marks: () => [], granted: () => true, cursor: async () => {},
    channels: async () => [{ id: 1, name: "data", type: "objects" }, { id: 2, name: "art", type: "design" }],
    read: async (plugin: string, table: string, where?: Record<string, never>) => api.plugin(plugin).read(table, where),
    write: (plugin: string) => api.plugin(plugin),
    member: () => ({ displayName: "x" }),
  } as unknown as BotContext;
  const run = (name: string, args: Record<string, string>) => [...allSkills(), ...objectsSkills].find((s) => s.name === name)!.run(context, args, env);
  return { api, run };
}

describe("agent data fixes", () => {
  it("keeps a ; inside an object's text and adds nothing when a value is wrong", async () => {
    const { run } = setup();
    await run("objects_define_type", { channel: "data", type: "Level", fields: "intro: text\nsize: number" });
    await run("objects_add", { channel: "data", type: "Level", name: "One", values: "intro = Run; jump; win; size = 3" });
    expect(await run("objects_read", { channel: "data", type: "Level" })).toMatch(/intro: "Run; jump; win",\s*size: 3/);
    await expect(run("objects_add", { channel: "data", type: "Level", name: "Two", values: "size = big" })).rejects.toThrow(/takes a number/);
    expect(await run("objects_read", { channel: "data", type: "Level" })).not.toMatch(/two:/);
  });

  it("deletes what is inside a frame with it", async () => {
    const { api, run } = setup();
    const nodes = [
      { ref: "f", kind: "frame", name: "Card", x: 0, y: 0, width: 100, height: 100, props: "{}" },
      { parent_ref: "f", ref: "g", kind: "group", name: "Icon", x: 0, y: 0, width: 10, height: 10, props: "{}" },
      { parent_ref: "g", kind: "rect", name: "Dot", x: 0, y: 0, width: 10, height: 10, props: "{}" },
      { kind: "rect", name: "Other", x: 200, y: 0, width: 10, height: 10, props: "{}" },
    ];
    await addNodes(api.plugin("design"), 2, withProps(nodes));
    await run("design_delete", { channel: "art", layers: "Card" });
    const left = (await api.plugin("design").read("design_nodes", { channel_id: 2 })).filter((n) => n.deleted !== true);
    expect(left.map((n) => n.name)).toEqual(["Other"]);
  });
});

function withProps(nodes: Record<string, unknown>[]): NewNode[] {
  return nodes.map((n) => ({ ...n, props: defaultProps(n.kind as NodeKind) }) as unknown as NewNode);
}
