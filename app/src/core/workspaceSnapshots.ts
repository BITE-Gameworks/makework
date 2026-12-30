// Compacting a workspace's history: a snapshot commit holds the tables at a cutoff, and an archive the commits before it
// (decision 0138). The archive is a chain of pieces, one per snapshot, so compacting again only stores what came since.
import { createSlices } from "./breathe";
import { contentRef, deleteContent, ensureContent, retainContent, setSynced, storedBlob } from "./content";
import { storeFile } from "./stream";
import { Ledger, newRowId, type ArchivedHistory, type SnapshotLoader, type StoredCheckpoint } from "../p2p/ledger";
import { compareCommits, verifyCommit, workspaceIdOf, type Commit, type SnapshotRef } from "../p2p/log";
import { registerDeclared } from "../system/declared";

// The whole history before a cutoff: what "Export archive" saves, and the content of archives made before pieces.
export interface WorkspaceArchive {
  version: 1;
  workspaceId: string;
  cutoffHash: string;
  commits: Commit[];
}

// The commits after the cutoff of the piece `previous` (its archive content; null for the first), up to `cutoffHash`.
// `start`: the content of the state they apply on.
export interface ArchivePiece {
  version: 2;
  workspaceId: string;
  cutoffHash: string;
  previous: string | null;
  start: string | null;
  commits: Commit[];
}

type ContentText = (ref: string) => Promise<string>;

// Where archives and states are kept: this device's content store, which the workspace's nodes and members copy from.
export interface SnapshotContent {
  text: ContentText;
  store(blob: Blob): Promise<{ hash: string; existed: boolean }>;
}

const sharedContent = (workspaceId: string): SnapshotContent => ({
  text: contentText(workspaceId),
  store: (blob) => storeFile(blob, { workspaceId }),
});

// Content by its reference, from this device or, when it isn't here, from the nodes and members that have it.
const contentText = (workspaceId: string): ContentText => async (ref) => {
  const hash = refOf(ref);
  const blob = (await storedBlob(hash)) ?? ((await ensureContent(workspaceId, hash)) ? await storedBlob(hash) : null);
  if (!blob) throw new Error("A part of the workspace's history archive can't be reached now.");
  return blob.text();
};

function refOf(content: string): string {
  const hash = content.startsWith("mwc:") ? content.slice(4) : "";
  if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error("The history archive reference is invalid.");
  return hash;
}

const verifyBatch = 500;

async function checkCommits({ workspaceId, commits }: ArchivePiece): Promise<void> {
  for (let from = 0; from < commits.length; from += verifyBatch) {
    const verified = await Promise.all(commits.slice(from, from + verifyBatch).map(async (raw, i) => {
      const commit = await verifyCommit(raw);
      const previous = commits[from + i - 1];
      return !!commit && commit.hash === raw.hash && (!previous || compareCommits(previous, commit) < 0)
        && (commit.server || await workspaceIdOf(commit)) === workspaceId;
    }));
    if (verified.includes(false)) throw new Error("The history archive has invalid changes.");
  }
}

// The archive's pieces, the newest first, until `enough` says so or it begins.
async function readPieces(ledger: Ledger, archive: string, text: ContentText, enough: (piece: ArchivePiece) => boolean): Promise<ArchivePiece[]> {
  const pieces: ArchivePiece[] = [];
  for (let next: string | null = archive; next; ) {
    const value: unknown = JSON.parse(await text(next));
    if (!isArchive(value) || value.workspaceId !== ledger.workspaceId) throw new Error("The history archive doesn't belong to this workspace.");
    const piece: ArchivePiece = value.version === 1 ? { ...value, version: 2, previous: null, start: null } : value;
    await checkCommits(piece);
    pieces.push(piece);
    next = enough(piece) ? null : piece.previous;
  }
  return pieces;
}

// Keep JSON.stringify's field order and escaping: the bytes determine the content hash.
// Make blobs as we go so encoding all the text as UTF-8 doesn't take another long turn.
async function snapshotBlob(value: ArchivePiece | StoredCheckpoint): Promise<Blob> {
  const slices = createSlices();
  const parts: BlobPart[] = [];
  const list = async (items: unknown[]) => {
    let text = "[";
    for (let i = 0; i < items.length; i++) {
      if (i) text += ",";
      text += JSON.stringify(items[i]);
      if (slices.due()) {
        parts.push(new Blob([text]));
        text = "";
        await slices.rest();
      }
    }
    parts.push(new Blob([text + "]"]));
  };
  parts.push("{");
  for (const [key, field] of Object.entries(value)) {
    if (field === undefined) continue;
    if (parts.length > 1) parts.push(",");
    parts.push(JSON.stringify(key) + ":");
    if (key === "tables" && "tables" in value) {
      parts.push("[");
      for (const [i, [table, rows]] of value.tables.entries()) {
        if (i) parts.push(",");
        parts.push("[" + JSON.stringify(table) + ",");
        await list(rows);
        parts.push("]");
      }
      parts.push("]");
    } else if (Array.isArray(field)) await list(field);
    else parts.push(JSON.stringify(field));
  }
  parts.push("}");
  return new Blob(parts);
}

const noArchive = "The previous snapshot has no history archive to preserve.";

// Makes a snapshot that leaves the newest `keep` commits as they are, with the changes that came too late for the last
// one. Null when there is nothing to compact.
export async function createWorkspaceSnapshot(ledger: Ledger, keep: number, content = sharedContent(ledger.workspaceId)): Promise<Commit | null> {
  let from: Pick<ArchivePiece, "previous" | "start"> | null = null;
  const cut = await ledger.cut(keep, async (first, base): Promise<ArchivedHistory> => {
    if (!base.archiveContent) throw new Error(noArchive);
    const pieces = await readPieces(ledger, base.archiveContent, content.text, (piece) => piece.commits.length > 0 && compareCommits(piece.commits[0], first) < 0);
    const oldest = pieces.at(-1)!;
    from = oldest;
    const start: unknown = oldest.start ? JSON.parse(await content.text(oldest.start)) : null;
    if (oldest.start && !isSnapshotState(start)) throw new Error("The history archive's data can't be read.");
    const state = start as StoredCheckpoint | null;
    if (state) registerDeclared(ledger, state);
    const commits = pieces.reverse().flatMap((piece) => piece.commits);
    if ((state?.index ?? 0) + commits.length !== base.index) throw new Error("The history archive isn't complete.");
    return { start: state, commits };
  });
  if (!cut) return null;
  if (cut.base && !cut.base.archiveContent) throw new Error(noArchive);
  const { previous, start } = from ?? { previous: cut.base?.archiveContent ?? null, start: cut.base?.content ?? null };
  const { state, order, vector, commits } = cut;
  const piece: ArchivePiece = { version: 2, workspaceId: ledger.workspaceId, cutoffHash: state.hash, previous, start, commits };
  const archived = await content.store(await snapshotBlob(piece));
  const stored = await content.store(await snapshotBlob(state));
  const release = retainContent(ledger.workspaceId, [archived.hash, stored.hash]);
  const ref: SnapshotRef = {
    version: 1, index: state.index, hash: state.hash, genesisHash: state.genesisHash, order, vector,
    content: contentRef(stored.hash), archiveContent: contentRef(archived.hash),
  };
  const id = newRowId();
  try {
    writeSnapshot(ledger, ref, state, id);
  } catch (error) {
    if (!stored.existed) await deleteContent(stored.hash);
    if (!archived.existed) await deleteContent(archived.hash);
    throw error;
  } finally {
    release();
  }
  setSynced(ledger.workspaceId, { kind: "archive", id }, true);
  await ledger.flush();
  await ledger.settleSnapshots();
  const commit = ledger.log().findLast((entry) => entry.commit.snapshot?.content === ref.content)?.commit; // lint-allow: once per snapshot
  if (!commit) throw new Error("The signed workspace snapshot wasn't saved.");
  return commit;
}

// Changes a snapshot in the log stands for but this device doesn't have, from that snapshot's archive: two snapshots made
// apart may each lack what the other has, and only one of them is what the log starts from.
export async function recoverOmitted(ledger: Ledger, content = sharedContent(ledger.workspaceId)): Promise<void> {
  for (const { commit: { snapshot } } of ledger.log()) {
    if (!snapshot?.archiveContent) continue;
    // Goes through the whole history, so only for snapshots, never for each commit.
    const vector = ledger.vector();
    const lacks = (commit: Pick<Commit, "replica" | "seq">) => commit.seq > (vector[commit.replica] ?? -1);
    if (!Object.entries(snapshot.vector).some(([replica, seq]) => lacks({ replica, seq }))) continue;
    const pieces = await readPieces(ledger, snapshot.archiveContent, content.text, () => false);
    await ledger.accept(pieces.reverse().flatMap((piece) => piece.commits).filter(lacks));
  }
}

function writeSnapshot(ledger: Ledger, ref: SnapshotRef, state: StoredCheckpoint, id: number): void {
  ledger.transact("workspace.snapshot", () => ledger.write({
    ext: "members", table: "members_snapshots", kind: "insert", id, values: {
      cutoff_index: ref.index, cutoff_hash: ref.hash, genesis_hash: ref.genesisHash, vector: JSON.stringify(ref.vector),
      content: ref.content, archive_content: ref.archiveContent ?? null, created_by: ledger.me, created_at: new Date().toISOString(),
    },
  }), { ref, state });
}

export function isSnapshotState(value: unknown): value is StoredCheckpoint {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const state = value as Partial<StoredCheckpoint>;
  return state.version === 1 && Number.isSafeInteger(state.index) && typeof state.hash === "string"
    && typeof state.genesisHash === "string" && Array.isArray(state.tables) && Array.isArray(state.rejected);
}

// The ledger's reader of snapshot states. `text` gives a content's text from this device's store (the app's, or a
// node's own: nodes have no IndexedDB), null when it isn't here. The declared plugins' tables in the state are
// registered first, so their rows decode.
export function snapshotLoader(ledger: () => Ledger, text: (hash: string) => Promise<string | null>): SnapshotLoader {
  return async (ref) => {
    const hash = ref.content.startsWith("mwc:") ? ref.content.slice(4) : "";
    const stored = /^[0-9a-f]{64}$/.test(hash) ? await text(hash) : null;
    if (stored === null) return null;
    let value: unknown;
    try {
      value = JSON.parse(stored);
    } catch (error) {
      console.warn("Workspace snapshot content isn't valid JSON:", error);
      return null;
    }
    if (!isSnapshotState(value)) return null;
    registerDeclared(ledger(), value);
    return value;
  };
}

// Exports end with the commits array. Split only between its entries, leaving JSON.parse to check each one.
async function parseArchive(text: string, workspaceId: string, cutoffHash: string): Promise<unknown> {
  const head = { version: 1, workspaceId, cutoffHash };
  const prefix = JSON.stringify(head).slice(0, -1) + ',"commits":[';
  if (!text.startsWith(prefix) || !text.endsWith("]}")) return JSON.parse(text);
  const commits: unknown[] = [];
  const slices = createSlices();
  let start = prefix.length;
  let depth = 0;
  let quoted = false;
  for (let i = start; i < text.length - 2; i++) {
    const ch = text[i];
    if (quoted && ch === "\\") i++;
    else if (ch === '"') quoted = !quoted;
    else if (!quoted) {
      if (ch === "{" || ch === "[") depth++;
      else if (ch === "}" || ch === "]") depth--;
      else if (ch === "," && depth === 0) {
        commits.push(JSON.parse(text.slice(start, i)));
        start = i + 1;
        if (slices.due()) await slices.rest();
      }
    }
  }
  if (start !== prefix.length || start < text.length - 2) commits.push(JSON.parse(text.slice(start, -2)));
  return { ...head, commits };
}

export async function readWorkspaceArchive(blob: Blob, workspaceId: string, cutoffHash: string, cutoffIndex: number): Promise<Commit[]> {
  const value = await parseArchive(await blob.text(), workspaceId, cutoffHash);
  if (!isArchive(value) || value.version !== 1 || value.workspaceId !== workspaceId || value.cutoffHash !== cutoffHash
    || value.commits.length !== cutoffIndex)
    throw new Error("This archive doesn't match the workspace snapshot.");
  const verified: (Commit | null)[] = [];
  const slices = createSlices();
  for (let from = 0; from < value.commits.length; from += verifyBatch) {
    verified.push(...await Promise.all(value.commits.slice(from, from + verifyBatch).map(verifyCommit)));
    if (slices.due()) await slices.rest();
  }
  const commits: Commit[] = [];
  const hashes = new Set<string>();
  for (let i = 0; i < verified.length; i++) {
    const commit = verified[i];
    if (!commit || commit.hash !== value.commits[i].hash
      || hashes.has(commit.hash) || (i > 0 && compareCommits(commits[i - 1], commit) >= 0)
      || (commit.server !== workspaceId && (commit.server !== "" || await workspaceIdOf(commit) !== workspaceId)))
      throw new Error("The archive contains an invalid or unrelated signed change.");
    hashes.add(commit.hash);
    commits.push(commit);
  }
  const genesis = commits.filter((commit) => commit.server === "");
  if (genesis.length !== 1 || await workspaceIdOf(genesis[0]) !== workspaceId
    || commits.at(-1)?.hash !== cutoffHash)
    throw new Error("The archive doesn't contain the signed snapshot cutoff.");
  return commits;
}

function isArchive(value: unknown): value is WorkspaceArchive | ArchivePiece {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const archive = value as Partial<Omit<ArchivePiece, "version">> & { version?: number };
  const ref = (content: unknown) => content === null || typeof content === "string";
  return (archive.version === 1 || (archive.version === 2 && ref(archive.previous) && ref(archive.start)))
    && typeof archive.workspaceId === "string" && typeof archive.cutoffHash === "string"
    && Array.isArray(archive.commits) && archive.commits.every((commit) =>
      !!commit && typeof commit === "object" && typeof commit.hash === "string");
}

// The whole history before the last cutoff as one file.
export async function exportWorkspaceArchive(ledger: Ledger, text = contentText(ledger.workspaceId)): Promise<Blob> {
  const base = ledger.snapshotForBootstrap()?.ref;
  if (!base?.archiveContent) throw new Error("The workspace has no history archive.");
  const pieces = await readPieces(ledger, base.archiveContent, text, () => false);
  const archive: WorkspaceArchive = {
    version: 1, workspaceId: ledger.workspaceId, cutoffHash: base.hash, commits: pieces.reverse().flatMap((piece) => piece.commits),
  };
  return new Blob([JSON.stringify(archive)]);
}
