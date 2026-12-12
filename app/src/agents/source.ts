// Where agents get what plugins contribute (skills and indexers). The agents plugin connects this to the plugin
// registry when it starts; tests give it plain lists. Nothing in agents/ imports the registry or any channel plugin.
import type { AgentIndexer, AgentSkill, MentionSource } from "../plugins/types";

export interface AgentSource {
  skills(): AgentSkill[];
  indexer(type: string): AgentIndexer | undefined;
  // What a channel type offers channels connected to it.
  mentions(type: string): MentionSource | undefined;
}

let source: AgentSource = { skills: () => [], indexer: () => undefined, mentions: () => undefined };

export const useAgentSource = (next: AgentSource): void => { source = next; };
export const agentSource = (): AgentSource => source;
