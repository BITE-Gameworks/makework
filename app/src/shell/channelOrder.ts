// A workspace's channels in the order the channel list shows them, and moving through them with the keyboard.
import { categoryOrder, orderedCategories } from "../core/categoryOrder";
import { typeLoads } from "../core/lightMode";
import { current, openChannel } from "../core/navigation";
import { isCollapsed, isUnread } from "../core/sidebar";
import { workspaces, type Category, type WorkspaceData } from "../core/workspaces";

// The order is personal (core/categoryOrder.ts): the account's stored order, new categories after in the workspace's.
// One whose channels all stay out of lightweight mode goes with them.
export function shownCategories(workspace: WorkspaceData): Category[] {
  return orderedCategories(workspace.categories, categoryOrder(workspace.id)).filter((category) =>
    workspace.channels.some((c) => c.categoryId === category.id && typeLoads(c.type)) || !workspace.channels.some((c) => c.categoryId === category.id));
}

interface Place { workspaceId: string; channelId: number }

// Channels in folded categories are left out, unless they have something new.
function placesIn(workspaceId: string): Place[] {
  const workspace = workspaces.byId[workspaceId];
  if (!workspace) return [];
  return shownCategories(workspace).flatMap((category) => workspace.channels
    .filter((c) => c.categoryId === category.id && typeLoads(c.type))
    .filter((c) => !isCollapsed(workspaceId, category.id) || isUnread(workspaceId, c.id) || c.id === current()?.channelId)
    .map((c) => ({ workspaceId, channelId: c.id })));
}

// The next place after (or before) the one open, around the end.
export function nextPlace<T>(places: readonly T[], at: number, by: 1 | -1): T | undefined {
  if (!places.length) return undefined;
  return places[at < 0 ? (by > 0 ? 0 : places.length - 1) : (at + by + places.length) % places.length];
}

export function stepChannel(by: 1 | -1): void {
  const here = current();
  if (!here) return;
  const places = placesIn(here.workspaceId);
  const next = nextPlace(places, places.findIndex((p) => p.channelId === here.channelId), by);
  if (next && next.channelId !== here.channelId) openChannel(next.workspaceId, next.channelId);
}

// The next channel with something new, in this workspace and then the others.
export function stepUnread(by: 1 | -1): void {
  const here = current();
  const places = workspaces.order.flatMap(placesIn);
  const at = places.findIndex((p) => p.workspaceId === here?.workspaceId && p.channelId === here.channelId);
  const around = at < 0 ? places : [...places.slice(at + 1), ...places.slice(0, at)];
  const next = (by > 0 ? around : around.toReversed()).find((p) => isUnread(p.workspaceId, p.channelId));
  if (next) openChannel(next.workspaceId, next.channelId);
}
