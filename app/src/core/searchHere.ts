// A search plugin's own SearXNG on this computer (SearchServer in plugins/types.ts; docs/ai.md, On one computer), which
// the desktop app runs. Its state is the main process's, so every window shows the same.
import type { PluginManifest, SearchServer, SearchServerState } from "../plugins/types";
import { bridged, desktop, type SearchHostStatus } from "./desktop";

function stateFor(pluginId: string, status: SearchHostStatus, aiNode: boolean): SearchServerState {
  const { state, version, progress, error, problem, get, command } = status;
  return { on: status.on.includes(pluginId), kept: status.kept.includes(pluginId), state, version, progress, error: error ?? problem, get, command, aiNode };
}

export function searchServerOf({ id, name }: Pick<PluginManifest, "id" | "name">): SearchServer | undefined {
  const bridge = desktop?.searchServer;
  if (!bridge) return undefined;
  return {
    watch(onState) {
      let status: SearchHostStatus | null = null;
      let aiNode = false;
      let over = false;
      const tell = (next: SearchHostStatus | null) => {
        status = next;
        if (status && !over) onState(stateFor(id, status, aiNode));
      };
      const stop = bridge.onStatus(tell);
      void bridge.status().then((first) => tell(status ?? first), () => {});
      void import("./ai").then((ai) => ai.aiNodeSearchesHere()).then((searches) => {
        aiNode = searches;
        tell(status);
      }, () => {});
      return () => {
        over = true;
        stop();
      };
    },
    setOn: async (on) => void await bridged(bridge.setOn(id, name, on)),
    start: () => bridged(bridge.start(id)),
    again: () => bridged(bridge.again(id)),
    update: () => bridged(bridge.update(id)),
    remove: () => bridged(bridge.remove()),
  };
}

// Gives the address of a plugin's server, starting it when needed. Null while it is off, still has to be downloaded or can't
// run.
export async function searchServerAddress(pluginId: string): Promise<(() => Promise<string>) | null> {
  const bridge = desktop?.searchServer;
  const status = await bridge?.status().catch(() => null);
  if (!bridge || !status?.on.includes(pluginId)) return null;
  const { state, kept } = status;
  if (state === "getting" || state === "failed" || (state === "starting" && !kept.includes(pluginId))) return null;
  return () => bridged(bridge.address(pluginId));
}

// The plugin is removed from this device.
export const dropSearchServer = (pluginId: string): void => void desktop?.searchServer?.drop(pluginId).catch(() => {});
