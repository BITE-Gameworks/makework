import { useAgentSource } from "../../../agents/source";
import { agentIndexerFor, agentSkills, mentionSourceFor, referenceSourceFor } from "../../registry";
import type { ClientPlugin } from "../../types";
import { agent } from "./agent";
import { leader } from "./leader";
import { coder } from "./coder";
import { isScratchpadName } from "../../../agents/scratchpad";
import { agentsPluginId } from "./settings";
import WorkspaceAgentSettings from "./WorkspaceAgentSettings";
import { appVersion } from "../../../core/version";

// Agents ask the plugin registry for the skills and indexers channel plugins contribute.
useAgentSource({ skills: agentSkills, indexer: agentIndexerFor, mentions: mentionSourceFor, references: referenceSourceFor });

export const agentsPlugin: ClientPlugin = {
  manifest: {
    id: agentsPluginId,
    icon: "bot",
    name: "Agentic bots",
    version: appVersion,
    description: "Bots that think with a language model you run yourself (a llama.cpp server), and the Coding agent bot that lends a coding agent like Claude Code its skills. Off by default. Set up in Workspace settings > Plugins.",
    author: "MakeWork",
  },
  bots: { agent, leader, coder },
  workspaceSettings: WorkspaceAgentSettings,
  categoryNote: (name) => (isScratchpadName(name) ? "for bots" : undefined),
};
