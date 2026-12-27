// The link to the other devices that run bots in a workspace (p2p/botHosts.ts), kept apart from core/bots.ts so the
// p2p side doesn't load the plugin registry.
import { botDevice } from "./botConfig";
import { readJson, writeJson } from "./storage";

const deviceKey = "botDevice";
let ownDevice = "";

// This device as bot settings name it when a bot may run on only one of its host's devices.
export function botDeviceId(): string {
  ownDevice ||= readJson<string>(deviceKey, "");
  if (!ownDevice) writeJson(deviceKey, ownDevice = crypto.randomUUID());
  return ownDevice;
}

// Whether this device may run the bot, when its host is the member here.
export const mayRunHere = (row: Parameters<typeof botDevice>[0]): boolean => [null, botDeviceId()].includes(botDevice(row));

export interface BotClaim { device: string; since: number }

export interface BotHostLink {
  readonly device: string;
  readonly readyAt: number;
  // This device's running bots: bot id -> when it started them.
  announce(running: Map<number, number>): void;
  // Bots other devices run.
  claims(): Map<number, BotClaim[]>;
  onChange(handler: () => void): () => void;
}

const links = new Map<string, BotHostLink>();
const handlers = new Set<(workspaceId: string) => void>();

export function registerBotHostLink(workspaceId: string, link: BotHostLink): () => void {
  links.set(workspaceId, link);
  handlers.forEach((handler) => handler(workspaceId));
  return () => {
    if (links.get(workspaceId) === link) links.delete(workspaceId);
  };
}

export const botHostLink = (workspaceId: string): BotHostLink | undefined => links.get(workspaceId);

export function onBotHostLink(handler: (workspaceId: string) => void): () => void {
  handlers.add(handler);
  return () => handlers.delete(handler);
}
