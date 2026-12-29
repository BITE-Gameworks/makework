// What a workspace's sync is doing, for the member to see (shell/SyncStatus.tsx): an unfinished copy looks like the workspace
// did weeks ago, since changes arrive oldest first.
import { createSignal } from "solid-js";
import type { SyncProgress } from "../p2p/sync";
import { peopleElsewhere, syncProgress } from "./serverless";

// Fewer than this arrive at once.
const worthSaying = 200;

const [lookingAround, setLookingAround] = createSignal<ReadonlySet<string>>(new Set());
export const lookAround = (id: string) => setLookingAround((all) => new Set(all).add(id));

export type ShownSync = Exclude<SyncProgress, { kind: "current" }>;

export function shownSync(id: string): ShownSync | null {
  const progress = syncProgress(id);
  if (!progress || progress.kind === "current") return null;
  if (progress.kind === "behind") return progress.missing >= worthSaying ? progress : null;
  return progress.first || peopleElsewhere(id) ? progress : null;
}

// Whether the first download is shown in place of the workspace.
export const hidesWorkspace = (id: string): boolean => !lookingAround().has(id) && shownSync(id)?.first === true;
