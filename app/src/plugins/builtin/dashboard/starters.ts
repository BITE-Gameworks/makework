// Channels whose data comes with ready-made graphs (DatasetProvider.widgets), and adding those to a dashboard at once.
import type { PluginClient } from "../../../api/client";
import { Changes } from "../../batch";
import type { ChannelContext } from "../../types";
import { newSource, newWidget, sourcesTable, widgetsTable } from "./model";

type Listed = ReturnType<NonNullable<ChannelContext["datasets"]>["list"]>;
export interface Starter { channelId: number; name: string; sets: Listed }

export function startersOf(listed: Listed, used: { channelId: number; key: string }[]): Starter[] {
  const starters = new Map<number, Starter>();
  for (const set of listed) {
    if (!set.widgets?.length || used.some((s) => s.channelId === set.channelId)) continue;
    const starter = starters.get(set.channelId) ?? { channelId: set.channelId, name: set.label.split(" · ")[0], sets: [] };
    starter.sets.push(set);
    starters.set(set.channelId, starter);
  }
  return [...starters.values()];
}

export interface Added { sources: number[]; widgets: number[] }
export async function addStarter(api: PluginClient, channelId: number, starter: Starter, after: number): Promise<Added> {
  const changes = new Changes();
  const kinds: (keyof Added)[] = [];
  let position = after;
  for (const { key, label, widgets } of starter.sets) {
    const uid = crypto.randomUUID();
    kinds.push("sources");
    changes.insert(sourcesTable, { channel_id: channelId, uid, config: JSON.stringify({ ...newSource(), name: label, channelId: starter.channelId, key }) });
    for (const widget of widgets ?? []) {
      kinds.push("widgets");
      changes.insert(widgetsTable, { channel_id: channelId, config: JSON.stringify({ ...newWidget(), showEmpty: false, ...widget, source: uid }), position: ++position });
    }
  }
  const added: Added = { sources: [], widgets: [] };
  (await changes.send(api)).forEach((id, i) => added[kinds[i]].push(id!));
  return added;
}
export async function removeStarter(api: PluginClient, added: Added): Promise<void> {
  const changes = new Changes();
  for (const id of added.widgets) changes.delete(widgetsTable, { id });
  for (const id of added.sources) changes.delete(sourcesTable, { id });
  await changes.send(api);
}
