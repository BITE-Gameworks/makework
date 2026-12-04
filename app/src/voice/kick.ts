// Keeping someone out of a call for a while. The kicks are p2p/voiceKick.ts's; the call, the bots and the menus reach
// them here.
export const kickDurations = [
  { label: "30 seconds", ms: 30_000 },
  { label: "5 minutes", ms: 5 * 60_000 },
  { label: "15 minutes", ms: 15 * 60_000 },
  { label: "1 hour", ms: 60 * 60_000 },
  { label: "6 hours", ms: 6 * 60 * 60_000 },
  { label: "24 hours", ms: 24 * 60 * 60_000 },
];
export const maxKickMs = kickDurations.at(-1)!.ms;

export interface ActiveKick { channel: number; by: number; until: number }

export interface VoiceKicks {
  kick(target: number, channel: number, ms: number): Promise<void>;
  // Ends a kick early.
  lift(target: number, channel: number): Promise<void>;
  // What keeps someone out of a channel's call now, if anything.
  find(user: number, channel: number): ActiveKick | null;
  // The calls someone was kicked from and may not join again yet.
  of(user: number): ActiveKick[];
}

type KickHandler = (workspaceId: string, userId: number, kick: ActiveKick) => void;

const links = new Map<string, VoiceKicks>();
const handlers = new Set<KickHandler>();

export function registerVoiceKicks(workspaceId: string, link: VoiceKicks): () => void {
  links.set(workspaceId, link);
  return () => {
    if (links.get(workspaceId) === link) links.delete(workspaceId);
  };
}

export const voiceKicks = (workspaceId: string): VoiceKicks | undefined => links.get(workspaceId);

// Runs when this account, or a bot it hosts, is kept out of a call; more than once for one kick.
export function onVoiceKick(handler: KickHandler): () => void {
  handlers.add(handler);
  return () => handlers.delete(handler);
}

export function receiveVoiceKick(...kick: Parameters<KickHandler>): void {
  for (const handler of [...handlers]) handler(...kick);
}
