// "Send to...": one channel hands a link, page, text or files to another channel that takes it (ShareTarget), picked by the
// user in shell/ShareDialog.tsx. The sender never knows which plugins take what.
import { createSignal } from "solid-js";
import { shareTargetFor } from "../plugins/registry";
import type { ShareItem } from "../plugins/types";
import { webPages } from "../plugins/webPages";
import { linkContext } from "./links";
import { can } from "./roles";
import { workspaces, type Channel } from "./workspaces";

const [request, setRequest] = createSignal<{ workspaceId: string; item: ShareItem } | null>(null);
export const shareRequest = request;
export const closeShare = () => setRequest(null);

export function share(workspaceId: string, item: ShareItem): void {
  setRequest({ workspaceId, item });
}

// The workspace's channels whose type takes this kind of item, when the user may add to them.
export function shareChannels(workspaceId: string, kind: ShareItem["kind"]): Channel[] {
  if (!can(workspaceId, "edit_content")) return [];
  return (workspaces.byId[workspaceId]?.channels ?? []).filter((c) => shareTargetFor(c.type)?.accepts.includes(kind));
}

export const shareLabel = (channel: Channel): string | undefined => shareTargetFor(channel.type)?.label;

// What the channel says it did with the item.
export async function sendTo(workspaceId: string, channel: Channel, item: ShareItem): Promise<string> {
  const target = shareTargetFor(channel.type);
  if (!target?.accepts.includes(item.kind)) throw new Error(`#${channel.name} doesn't take this.`);
  return (await target.receive(item, { ...linkContext(workspaceId, channel), webPages })) || `Sent to #${channel.name}.`;
}
