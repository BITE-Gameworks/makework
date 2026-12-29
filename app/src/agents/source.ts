// Where agents get what plugins contribute (skills, indexers and pages to read). The agents plugin connects this to the plugin
// registry when it starts; tests give it plain lists. Nothing in agents/ imports the registry or any channel plugin.
import type { AgentIndexer, AgentSkill, MentionSource, ReferenceSource } from "../plugins/types";

export interface AgentSource {
  skills(): AgentSkill[];
  indexer(type: string): AgentIndexer | undefined;
  // What a channel type offers channels connected to it.
  mentions(type: string): MentionSource | undefined;
  // The pages of a channel type that a member can pick for them.
  references(type: string): ReferenceSource | undefined;
}

let source: AgentSource = { skills: () => [], indexer: () => undefined, mentions: () => undefined, references: () => undefined };

export const useAgentSource = (next: AgentSource): void => { source = next; };
export const agentSource = (): AgentSource => source;
