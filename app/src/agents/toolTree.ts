// The connector's tools as a tree: an agent starts with the tools most sessions need and the names of the kinds of
// channels, and lists the tools of a kind when it gets to one (decision 0122). A session starts with a fraction of the
// tokens that way, and still reaches every tool.
import { channelTypeHints, isLookup, type AgentSkill } from "./skillKit";

// Kinds whose tools are always listed: what agents are asked for in a workspace, and how they answer.
const listedKinds = new Set(["tasks", "chat"]);

// The kind a skill is found under, or null for one that is always listed.
export function kindOf(skill: AgentSkill): string | null {
  const server = skill.permissions?.find((p) => p.startsWith("mcp:"));
  if (server) return server;
  return !skill.channelType || listedKinds.has(skill.channelType) ? null : skill.channelType;
}

export const looksOnly = (skill: AgentSkill): boolean => skill.lookup ?? isLookup(skill.name);

const kindsOf = (skills: AgentSkill[]) => [...new Set(skills.flatMap((s) => kindOf(s) ?? []))];

const callArgs = {
  type: "object",
  properties: {
    tool: { type: "string", description: "Its name, from tools_list." },
    arguments: { type: "object", description: "Its arguments by name.", additionalProperties: true },
  },
  required: ["tool"],
};

// Looking and changing are two tools, so a client can allow one without asking and still ask for the other.
export function treeTools(skills: AgentSkill[]) {
  const kinds = kindsOf(skills);
  if (!kinds.length) return [];
  const tool = (name: string, title: string, description: string, readOnlyHint: boolean, inputSchema: object) =>
    ({ name, title, description, annotations: { title, readOnlyHint }, inputSchema });
  return [
    tool("tools_list", "Tools list", `More tools, by what they work on: ${kinds.join(", ")}. Lists the tools of one kind with their arguments; run them with tool_look or tool_use.`,
      true, { type: "object", properties: { kind: { type: "string", description: "One of the kinds." } }, required: ["kind"] }),
    tool("tool_look", "Tool look", "Runs a tool from tools_list that only looks (marked so there).", true, callArgs),
    tool("tool_use", "Tool use", "Runs any tool from tools_list, also ones that change things.", false, callArgs),
  ];
}

function argumentsLine(skill: AgentSkill): string {
  if (skill.schema) return `\n  arguments: ${JSON.stringify(skill.schema)}`;
  return `(${Object.entries(skill.args).map(([name, type]) => (type === "string" ? name : `${name}: ${type}`)).join(", ")})`;
}

export function listTools(skills: AgentSkill[], wanted: unknown): string {
  const kind = String(wanted ?? "").trim().toLowerCase();
  const found = skills.filter((s) => kindOf(s)?.toLowerCase() === kind);
  if (!found.length) throw new Error(`There are no tools for '${kind}'. Kinds: ${kindsOf(skills).join(", ")}.`);
  const about = channelTypeHints[kind];
  return [
    `Tools for ${kind}${about ? ` (${about})` : ""}. Arguments are text unless marked; one left out is empty.`,
    ...found.map((s) => `- ${s.name}${argumentsLine(s)}${looksOnly(s) ? " [only looks]" : ""}: ${s.description}`),
  ].join("\n");
}

export interface ToolCall { name?: unknown; arguments?: Record<string, unknown> }

// What a call through the tree means: the tool itself with its own arguments. `looking`: it came through tool_look.
export function unwrapped(call: ToolCall): { call: ToolCall; looking: boolean } {
  if (call.name !== "tool_look" && call.name !== "tool_use") return { call, looking: false };
  let given = call.arguments?.arguments;
  // Some clients send a nested object as its JSON text.
  if (typeof given === "string") {
    try {
      given = JSON.parse(given || "{}");
    } catch {
      throw new Error("'arguments' must be an object.");
    }
  }
  if (given !== undefined && given !== null && (typeof given !== "object" || Array.isArray(given))) throw new Error("'arguments' must be an object.");
  return { call: { name: String(call.arguments?.tool ?? "").trim(), arguments: (given ?? {}) as Record<string, unknown> }, looking: call.name === "tool_look" };
}
