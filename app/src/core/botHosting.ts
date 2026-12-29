// Who runs a bot: a member (its host), on any of their devices or on one of them. A Coding agent bot can have no host:
// it waits for the first member whose agents need one (agents/coderAccess.ts).
import { botConfig } from "./botConfig";
import { workspaceApi } from "./workspaces";

type Row = Readonly<Record<string, unknown>>;

// In place of a host's user id. No member has it, so no app takes such a bot for its own.
export const noHost = 0;
export const isFree = (row: Row): boolean => Number(row.host) === noHost;
export const canBeFree = (type: string): boolean => type === "coder";

// `device`: the only device of the host that may run it (core/botHosts.ts botDeviceId), null for any.
export async function moveBot(workspaceId: string, row: Row, host: number, device: string | null): Promise<void> {
  const { _device: _, ...config } = botConfig(row);
  const next = device ? { ...config, _device: device } : config;
  await workspaceApi(workspaceId).plugin("bots").call("update", { id: Number(row.id), host, config: JSON.stringify(next) });
}
