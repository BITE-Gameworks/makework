// Compacts a workspace's history by itself, so a full replay never covers more than about twice the changes the workspace
// keeps (setting "history.keep", decision 0138). A device of a member with "Manage history" makes the snapshot, since every
// member checks its signer; each device deletes its old changes only once a node holds their archive.
import { createSlices } from "./breathe";
import { lightMode } from "./lightMode";
import { can } from "./roles";
import { createWorkspaceSnapshot, recoverOmitted } from "./workspaceSnapshots";
import type { Ledger } from "../p2p/ledger";
import type { Commit } from "../p2p/log";
import type { NodeLink } from "../p2p/nodes";
import type { WorkspaceSync } from "../p2p/sync";
import { historyKeepKey, historyKept } from "../system/workspace";

const importBatch = 200;
const checkEveryMs = 5 * 60_000;
// Devices that may compact wait a different time each, so the first one's snapshot reaches the others.
const spreadMs = 20 * 60_000;
// Two snapshots made at once would each lack the late changes of the other: nothing is deleted until one has settled.
const deleteAfterMs = 24 * 3_600_000;

export const historyKeep = (ledger: Ledger): number =>
  historyKept(ledger.select("workspace", "workspace_settings", { key: historyKeepKey })[0]?.value);

export function compactionDue(ledger: Ledger): boolean {
  return ledger.sinceCompaction > 2 * historyKeep(ledger) || ledger.lateCommits().length > 0;
}

export function keepCompacted(
  ledger: Ledger, sync: Pick<WorkspaceSync, "isCaughtUp" | "peersWithData">, nodes: Pick<NodeLink, "askHoldings">,
): () => void {
  let busy = false;
  let dueAt: number | null = null;
  const check = async () => {
    // Alone, this device may lack what others wrote meanwhile, and would compact without it.
    if (!sync.isCaughtUp() || sync.peersWithData() === 0) return;
    await ledger.settleSnapshots();
    await recoverOmitted(ledger);
    await deleteCompacted(ledger, nodes);
    if (lightMode() || !can(ledger.workspaceId, "manage_history") || !compactionDue(ledger)) return void (dueAt = null);
    dueAt ??= Date.now() + Math.random() * spreadMs;
    if (Date.now() < dueAt) return;
    dueAt = null;
    await createWorkspaceSnapshot(ledger, historyKeep(ledger));
  };
  const timer = setInterval(() => {
    if (busy) return;
    busy = true;
    void check().catch((e) => console.warn(`History of '${ledger.workspaceId}' not compacted:`, e)).finally(() => (busy = false));
  }, checkEveryMs);
  return () => clearInterval(timer);
}

// Workspaces whose archive was imported to look through: their old changes stay until the app closes.
const browsed = new Set<string>();

export async function importHistory(ledger: Ledger, commits: Commit[]): Promise<void> {
  browsed.add(ledger.workspaceId);
  // Each archived change has to be inserted before the retained history.
  const slices = createSlices();
  for (let from = 0; from < commits.length; from += importBatch) {
    await ledger.accept(commits.slice(from, from + importBatch));
    if (slices.due()) await slices.rest();
  }
}

export async function deleteCompacted(ledger: Ledger, nodes: Pick<NodeLink, "askHoldings">): Promise<number> {
  const base = ledger.snapshotForBootstrap();
  if (!base?.ref.archiveContent || browsed.has(ledger.workspaceId) || Date.now() - base.commit.time < deleteAfterMs || !ledger.holdsCompacted()) return 0;
  // Every piece of the archive, and the states they start with.
  const kept = ledger.select("members", "members_snapshots", {}).flatMap((row) => [row.content, row.archive_content])
    .filter((ref): ref is string => typeof ref === "string").map((ref) => ref.slice("mwc:".length));
  const held = await nodes.askHoldings(kept);
  return kept.every((hash) => held.has(hash)) ? ledger.compactSnapshot(base.commit.hash) : 0;
}
