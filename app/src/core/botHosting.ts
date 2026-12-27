// Who runs a bot: a member (its host), on any of their devices or on one of them.
import { botConfig } from "./botConfig";
import { workspaceApi } from "./workspaces";

type Row = Readonly<Record<string, unknown>>;

// `device`: the only device of the host that may run it (core/botHosts.ts botDeviceId), null for any.
export async function moveBot(workspaceId: string, row: Row, host: number, device: string | null): Promise<void> {
  const { _device: _, ...config } = botConfig(row);
  const next = device ? { ...config, _device: device } : config;
  await workspaceApi(workspaceId).plugin("bots").call("update", { id: Number(row.id), host, config: JSON.stringify(next) });
}
