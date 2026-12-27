import { expect, it } from "vitest";
import type { AgentSkill } from "../../src/agents/skillKit";
import { kindOf, listTools, treeTools, unwrapped } from "../../src/agents/toolTree";

const skill = (name: string, extra: Partial<AgentSkill> = {}): AgentSkill =>
  ({ name, description: `Does ${name}.`, args: { channel: "string", size: "number" }, permissions: [], run: async () => "", ...extra });
const skills = [
  skill("search"), skill("tasks_read", { channelType: "tasks" }),
  skill("design_look", { channelType: "design" }), skill("design_add", { channelType: "design" }),
  skill("mcp_docs_find", { permissions: ["mcp:docs"], lookup: true, schema: { type: "object", properties: { q: { type: "string" } } } }),
];

it("always lists general and task tools, and the rest by kind", () => {
  expect(skills.filter((s) => kindOf(s) === null).map((s) => s.name)).toEqual(["search", "tasks_read"]);
  const [list, look, use] = treeTools(skills);
  expect(list.description).toContain("design, mcp:docs");
  expect([list, look, use].map((t) => t.annotations.readOnlyHint)).toEqual([true, true, false]);
  expect(treeTools(skills.slice(0, 2))).toEqual([]);
  const text = listTools(skills, "Design");
  expect(text).toContain("- design_look(channel, size: number) [only looks]: Does design_look.");
  expect(text).toContain("- design_add(channel, size: number): Does design_add.");
  expect(text).not.toContain("tasks_read");
  expect(listTools(skills, "mcp:docs")).toContain('"q"');
  expect(() => listTools(skills, "paint")).toThrow(/Kinds: design, mcp:docs/);
});

it("unwraps a call to the tool it names", () => {
  expect(unwrapped({ name: "tool_look", arguments: { tool: "design_look", arguments: { channel: "ui" } } }))
    .toEqual({ call: { name: "design_look", arguments: { channel: "ui" } }, looking: true });
  expect(unwrapped({ name: "tool_use", arguments: { tool: "design_add", arguments: '{"channel":"ui"}' } }).call.arguments).toEqual({ channel: "ui" });
  expect(unwrapped({ name: "search", arguments: { words: "a" } })).toEqual({ call: { name: "search", arguments: { words: "a" } }, looking: false });
  expect(() => unwrapped({ name: "tool_use", arguments: { tool: "x", arguments: "no" } })).toThrow(/must be an object/);
});
