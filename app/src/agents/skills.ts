// Every skill an agent can have, and which of them a task is offered. The general ones live here (search, memory, web);
// the skills for a kind of channel come from the plugin that owns it (`ClientPlugin.agentSkills`, via agents/source.ts).
import type { BotContext } from "../plugins/types";
import { permissionInfo, type Permission } from "../p2p/permissions";
import { channelSkills } from "./skillsChannels";
import { memorySkills } from "./skillsMemory";
import { searchSkills } from "./skillsSearch";
import { webSkills } from "./skillsWeb";
import { iconSkills } from "./skillsIcons";
import { photoSkills } from "./skillsPhotos";
import { mcpSkills } from "./mcp";
import { connectorApiTools } from "./connectorApi";
import { agentSource } from "./source";
import { aiOn } from "../core/ai/settings";
import { channelTypeHints, scratchpadFor, type AgentSkill } from "./skillKit";

export type { AgentSkill, SkillEnv, SkillResult } from "./skillKit";
export { findChannel } from "./skillKit";

export const generalSkills: AgentSkill[] = [...searchSkills, ...memorySkills, ...webSkills, ...photoSkills, ...iconSkills, ...channelSkills];

export const allSkills = (): AgentSkill[] => [...generalSkills, ...agentSource().skills()];

// The skills whose permissions the bot holds and whose channel type the workspace has, so the model chooses among
// tools it can use, then the tools of the MCP servers it may use.
export async function skillsFor(context: BotContext, sees: boolean): Promise<AgentSkill[]> {
  const types = new Set((await context.channels()).map((c) => c.type));
  if (await scratchpadFor(context)) for (const type of Object.keys(channelTypeHints)) types.add(type);
  const own = allSkills().filter((skill) =>
    skill.permissions.every(context.granted) && holdsRoles(context, skill) && (!skill.channelType || types.has(skill.channelType)) && (sees || !skill.sees) && (!skill.ai || aiOn(skill.ai)));
  const byName = new Map(own.map((skill) => [skill.name, skill]));
  for (const skill of await mcpSkills(context)) if (!byName.has(skill.name)) byName.set(skill.name, skill);
  return [...byName.values()];
}

// The workspace's plugin API (agents/connectorApi.ts) as skills, for whatever no specific skill does. Each call
// checks read:<plugin> or write:<plugin> itself. The connector offers the same tools under these names.
export const apiSkills: AgentSkill[] = connectorApiTools.map((tool) => ({
  name: tool.name,
  description: tool.description,
  args: Object.fromEntries(Object.keys((tool.inputSchema.properties ?? {}) as object).map((key) => [key, "string" as const])),
  schema: { ...tool.inputSchema, additionalProperties: false },
  lookup: tool.readOnly,
  permissions: [],
  run: (context, args) => tool.run(context, args),
}));

// What an agent in chat may use: its skills, then the plugin API.
export const taskSkills = async (context: BotContext, sees: boolean): Promise<AgentSkill[]> => [...await skillsFor(context, sees), ...apiSkills];

const holdsRoles = (context: BotContext, skill: AgentSkill) => (skill.roles ?? []).every((p) => context.can(context.bot.id, p));

const abilityOf = (permission: string): string =>
  permission === "web" ? "search the web or read web pages"
    : permission.startsWith("mcp:") ? `use the tools of the MCP server ${permission.slice(4)}`
    : permission === "memory" ? "use the workspace index and notes"
      : permission === "write:channels" ? "create and rename channels and categories"
        : permission.startsWith("write:") ? `change ${permission.slice(6)} channels`
        : `look into ${permission.slice(5)} channels`;

// What this bot could do with more permissions (only for channel types the workspace has), and who can give them, so it
// can say so instead of claiming it is impossible: bot permissions come from members who manage bots, workspace
// permissions from the bot's roles.
export async function lockedAbilities(context: BotContext): Promise<string[]> {
  const types = new Set((await context.channels()).map((c) => c.type));
  const missing = new Set<string>();
  const roleLocked = new Map<string, Set<string>>();
  for (const skill of allSkills()) {
    if (skill.channelType && !types.has(skill.channelType)) continue;
    for (const permission of skill.permissions) if (!context.granted(permission)) missing.add(permission);
    if (skill.permissions.every(context.granted))
      for (const role of skill.roles ?? []) if (!context.can(context.bot.id, role)) roleLocked.set(role, (roleLocked.get(role) ?? new Set()).add(abilityOf(skill.permissions.at(-1)!)));
  }
  // Reading a channel type is implied by changing it; list one ability per type.
  const bot = [...missing].filter((p) => !(p.startsWith("read:") && missing.has(`write:${p.slice(5)}`)))
    .map((p) => `${abilityOf(p)} (${context.whyNot?.(p) ?? "a member who manages bots can allow it in Workspace settings > Bots"})`);
  const roles = [...roleLocked].map(([role, abilities]) =>
    `${[...abilities].join(", ")} (your roles lack "${permissionInfo[role as Permission]?.label ?? role}": a member who manages roles can give you a role with it in Workspace settings > Roles)`);
  return [...bot, ...roles];
}
