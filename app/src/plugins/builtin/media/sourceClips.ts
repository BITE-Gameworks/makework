// Files of other channels for an agent to use in an Audio or Video channel, as members connect them (media/sources).
import { findChannel, type Channel } from "../../../agents/skillKit";
import type { BotContext, SourceItem } from "../../types";

export async function fileFrom(context: BotContext, own: Channel, channelName: unknown, fileName: unknown, usable: (item: SourceItem) => boolean): Promise<{ from: Channel; item: SourceItem }> {
  const from = await findChannel(context, String(channelName));
  if (!context.granted(`read:${from.type}`)) throw new Error(`Reading #${from.name} needs the permission read:${from.type}: ask for it with permission_request.`);
  const { channelSources } = await import("../../sources");
  const sources = channelSources(context.workspaceId, own.id);
  const items = (await sources.list(from.id)).filter((i) => i.kind === "file" && usable(i));
  const wanted = String(fileName ?? "").trim().toLowerCase();
  const stem = (name: string) => name.toLowerCase().replace(/\.[^.]+$/, "");
  const found = items.find((i) => i.name.toLowerCase() === wanted) ?? items.find((i) => stem(i.name) === stem(wanted));
  if (!found) throw new Error(`#${from.name} has no such file "${String(fileName ?? "")}". It has: ${items.slice(0, 40).map((i) => i.name).join(", ") || "none that fit"}.`);
  return { from, item: await sources.ready(from.id, found.id) };
}
