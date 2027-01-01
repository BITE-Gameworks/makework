// A serverless workspace's data as a log of signed commits. The tables are what replaying every accepted commit in
// order gives; a commit is accepted when its author was allowed to make all of its changes at that point (policy).
// Local writes are checked and applied right away, then signed, stored and sent. A commit from a peer that sorts
// before ones already applied makes the log replay from that point, so every member ends up with the same tables.
// Replays start at the closest checkpoint before the late commit (tables kept every 256 commits, thinned out with
// age; a durable copy is written every 2,048 commits while idle and on close). Late commits arriving within
// `coalesceMs` replay once: replaying the whole log each time cost about 105 ms per late commit at 3,000 commits and
// held chat messages back by seconds (mesh-test NODES-REPORT.md, F1).
// A signed snapshot holds the tables at a cutoff well behind the newest commit. The newest one is the log's `base`: no
// replay goes back past it, and the commits before it may be deleted (decision 0138).
import { createSlices } from "../core/breathe";
import type { ApiValue, ServerEvent } from "../api/types";
import { MockBackend, type Services } from "../system/backend";
import { MockPluginData, convertValues, notOwned, requireColumn, requireWhere, type PluginStore, type JsonRow, type MockManifest, type Values } from "../system/data";
import { AccessDenied } from "../system/errors";
import { identifier, toJson } from "../system/values";
import { sign } from "../core/identity";
import { compareText } from "../core/text";
import {
  compareCommits, genesisAction, replayCommit, workspaceIdOf, signCommit, userNumberOf, verifyCommits,
  type Commit, type Op, type SnapshotRef, type UnsignedCommit,
} from "./log";

export interface Signer {
  author: string;
  key: { x: string; y: string };
  privateKey: CryptoKey;
  replica: string;
}

export type SnapshotLoader = (ref: SnapshotRef) => Promise<StoredCheckpoint | null>;

interface AcceptedSnapshot {
  commit: Commit;
  index: number;
  ref: SnapshotRef;
}

// The snapshot the log starts from. `place`: how many commits here sort up to its cutoff (none of them is replayed).
// `loaded`: read from its state only when a replay needs it.
interface Base {
  commit: Commit;
  ref: SnapshotRef;
  place: number;
  loaded: { tables: Tables; rejected: [string, string][] } | null;
}

// The history from a piece of the archive on (core/workspaceSnapshots.ts): the state it starts with (null: the
// workspace's beginning) and its commits up to the base's cutoff.
export interface ArchivedHistory {
  start: StoredCheckpoint | null;
  commits: Commit[];
}

// What a new snapshot holds, to be stored and signed (`Ledger.cut`). `commits`: those since the previous archive piece,
// or since `history` when changes that came late were put in their place.
export interface HistoryCut {
  // What the log started from.
  base: SnapshotRef | null;
  state: StoredCheckpoint;
  order: SnapshotRef["order"];
  vector: Record<string, number>;
  commits: Commit[];
  history: ArchivedHistory | null;
}

export interface HistoryNotice {
  kind: "rejected" | "overwritten";
  commit: Commit;
  by?: Commit;
  fields: string[];
  channelId: number | null;
  reason?: string;
}

// Why a change is not allowed, or null when it is.
export type Policy = (context: PolicyContext) => string | null;

export interface PolicyContext {
  author: number;
  owner: number;
  action: string;
  op: Op;
  before: JsonRow | null;
  after: JsonRow | null;
  // The commit's signed time. A rule that depends on time (an invite's expiry) reads this, never the clock, so
  // every member replays the same commit to the same verdict.
  time: number;
  rows(ext: string, table: string, where?: Record<string, ApiValue>): JsonRow[];
  creator(ext: string, table: string, id: number): number | null;
}

export interface CommitStore {
  // `load` gives copies, not the objects `add` was given: the ledger may then drop old commits' ops from memory.
  copies?: boolean;
  load(workspaceId: string): Promise<Commit[]>;
  add(workspaceId: string, commits: Commit[]): Promise<void>;
  compact?(workspaceId: string, hashes: string[]): Promise<void>;
  loadCheckpoint?(workspaceId: string): Promise<StoredCheckpoint | null>;
  saveCheckpoint?(workspaceId: string, checkpoint: StoredCheckpoint): Promise<void>;
  deleteCheckpoint?(workspaceId: string): Promise<void>;
}

interface RowState {
  values: Record<string, ApiValue>;
  creator: number;
}

type Tables = Map<string, Map<number, RowState>>;
type Change = ServerEvent["change"];
type Changes = Map<string, Map<number, Change>>;

interface Pending {
  action: string;
  // The time of the commit this request will become: taken once when the request starts, so the policy check this
  // device runs and the policy checks every member replays later see the same instant.
  time: number;
  ops: Op[];
  undo: { key: string; id: number; previous: RowState | undefined }[];
  changed: Changes;
  snapshot?: { ref: SnapshotRef; state: StoredCheckpoint };
  // The bot these changes are made for (the commit's `as`).
  as?: number;
  // The member who asked the bot for them: each change must pass the rules as theirs too. Checked only here, on the
  // bot's host, which is trusted with the bot anyway; not part of the commit.
  for?: number;
}

// The bot's own data (memory, index) is its own, whoever asked.
const botsOwnPlugin = "bots";

// The tables after applying the first `index` commits. Rows are replaced on every change, never changed in place,
// so a copy of each table's map is enough.
interface Checkpoint {
  index: number;
  tables: Tables;
  genesis: Commit | null;
}

export interface StoredCheckpoint {
  version: 1;
  index: number;
  hash: string;
  genesisHash: string;
  tables: [string, [number, RowState][]][];
  rejected: [string, string][];
  // Only in a device's own checkpoint: the base it was made on, and the snapshots refused so far.
  base?: string;
  refused?: [string, string][];
  // Also only there: the workspace's plugins when it was saved, which may be newer than its tables.
  plugins?: RowState[];
}

const checkpointEvery = 256;
// Not final, unlike other reasons to refuse a snapshot: a newer app may know the tables.
const unreadableTables = "Snapshot tables don't match this workspace's registered data.";
// A saved state has a table of every plugin its device knew, also of those added after the state's place in the log.
const isUnknownEmpty = (known: Map<string, unknown>, [key, rows]: StoredCheckpoint["tables"][number]) =>
  !known.has(key) && Array.isArray(rows) && rows.length === 0;
const persistCheckpointEvery = 2048;
// The stored checkpoint stays this far behind the newest commit. Members write at the same time, so their commits often
// sort just before the newest ones here, and one landing before the only checkpoint replays the whole history.
const storedBehind = 256;
const coalesceMs = 20;

// Checkpoints near the end are dense, older ones sparse: the last few at 256, 1,024 and 4,096 commits apart, then
// every 16,384th. Late commits usually land near the end (their clocks are recent).
function keepCheckpoint(index: number, newest: number): boolean {
  const age = newest - index;
  return age <= 2 * checkpointEvery || (index % 1024 === 0 && age <= 2 * 1024) || (index % 4096 === 0 && age <= 2 * 4096)
    || index % 16384 === 0;
}

// Commits older than the last this many keep only what ordering, sync and the history list need: their ops are
// dropped and read back from the store when a replay or a peer needs them (`hydrate`, `inFull`). The full log took
// most of the page's memory (88 of 186 MB for three workspaces).
const recentCommits = 4096;
const noOps = Object.freeze([]) as unknown as Op[];

const copyTables = (tables: Tables): Tables => new Map([...tables].map(([key, rows]) => [key, new Map(rows)]));

// Ids are unique without coordination and roughly in creation order: milliseconds times 2048 plus a random
// part, counting up within this client. That stays below 2^53 until the year 2109.
let lastId = 0;
export function newRowId(): number {
  lastId = Math.max(Date.now() * 2048 + Math.floor(Math.random() * 2048), lastId + 1);
  return lastId;
}

// How far past this device's clock an id may follow another member's row, so one clock far ahead can't pull everyone along.
const followMs = 10 * 60_000;

// An id later than `after`, a row this device knows, also when this device's clock is behind its author's.
export function rowIdAfter(after: number): number {
  const id = newRowId();
  if (id > after || after > (Date.now() + followMs) * 2048) return id;
  return after + 1 + Math.floor(Math.random() * 2048);
}

const tableKey = (ext: string, table: string) => `${ext}/${table}`;
const lateReason = "This change arrived after the history before it was compacted. The next compaction adds it.";
const rowExists = (id: number) => `Row ${id} already exists.`;

function snapshotPrefixHas(ref: SnapshotRef, commit: Commit): boolean {
  return commit.seq <= (ref.vector[commit.replica] ?? -1);
}

function compareWithCutoff(ref: SnapshotRef, commit: Commit): number {
  return commit.clock - ref.order.clock || compareText(commit.author, ref.order.author)
    || compareText(commit.replica, ref.order.replica) || commit.seq - ref.order.seq || compareText(commit.hash, ref.hash);
}

const covers = (vector: Record<string, number>, other: Record<string, number>): boolean =>
  Object.entries(other).every(([replica, seq]) => (vector[replica] ?? -1) >= seq);

// Every device picks the same snapshot: the latest cutoff, then the one with more changes before it.
function compareSnapshots(a: Commit, b: Commit): number {
  const [x, y] = [a.snapshot!, b.snapshot!];
  return x.order.clock - y.order.clock || compareText(x.order.author, y.order.author) || compareText(x.order.replica, y.order.replica)
    || x.order.seq - y.order.seq || x.index - y.index || compareCommits(a, b);
}

// Where a row of a commit refused for an id clash goes when the commit is written again: the same millisecond (so
// the row keeps its place in creation order), another random part, following from `seed` so a restart gets the same.
function movedId(id: number, seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619) >>> 0;
  return Math.floor(id / 2048) * 2048 + ((id % 2048) + 1 + (h % 2047)) % 2048;
}

// An op with the rows its commit inserted moved to new ids: its own id, and values pointing at one (an attachment's
// message_id).
function movedOp(op: Op, moved: Map<number, number>): Op {
  const id = moved.get(op.id) ?? op.id;
  if (!op.values) return { ...op, id };
  const values = Object.fromEntries(Object.entries(op.values).map(([k, v]) => [k, typeof v === "number" ? moved.get(v) ?? v : v]));
  return { ...op, id, values };
}

// An op's values checked against its columns, or why they don't fit. Replays reuse it instead of checking every value
// again; it is cleared when plugins' tables change (`reregister`), since a column a plugin update added makes an op fit.
let checked = new WeakMap<Op, { values: Record<string, ApiValue> } | { error: string }>();

export class Ledger {
  private readonly manifests = new Map<string, MockManifest>();
  private readonly commits: Commit[] = [];
  private readonly hashes = new Set<string>();
  // Signatures of the commits in the log, and of received ones still being checked and stored (see `accept`).
  private readonly sigs = new Set<string>();
  private readonly inflight = new Set<string>();
  // Resolves when the batch received before has been stored and applied (see `accept`).
  private acceptTurn: Promise<void> = Promise.resolve();
  private readonly rejected = new Map<Commit, string>();
  private readonly snapshotStates = new Map<string, StoredCheckpoint>();
  private base: Base | null = null;
  // Snapshots that don't match the history here, and those whose state isn't on this device yet.
  private readonly refusedSnapshots = new Map<string, string>();
  private readonly unavailableSnapshots = new Set<string>();
  // Snapshots this device made: their state is its own.
  private readonly ownSnapshots = new Set<string>();
  private settling: Promise<unknown> = Promise.resolve();
  // This device's commits refused because another member's change took a row id first, to be written again.
  private clashes: Commit[] = [];
  private redoing = false;
  private tables: Tables = new Map();
  private applied = 0;
  private checkpoints: Checkpoint[] = [];
  private persistedCheckpointIndex: number | null = null;
  private cancelCheckpointWrite: (() => void) | null = null;
  private checkpointWriting: Promise<void> = Promise.resolve();
  // The earliest place of commits added but not applied yet (waiting `coalesceMs` for more late ones), and who waits.
  private dirty: number | null = null;
  private dirtyTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly dirtyWaiters: (() => void)[] = [];
  private genesis: Commit | null = null;
  private clock = 0;
  private seq = 0;
  private pending: Pending | null = null;
  private signing: Promise<void> = Promise.resolve();
  private readonly listeners = new Set<(event: ServerEvent) => void>();
  private readonly noticeListeners = new Set<(notices: HistoryNotice[]) => void>();
  private readonly sentNotices = new Set<string>();
  private readonly sent = new Set<(commits: Commit[]) => void>();
  private readonly readyWaiters: (() => void)[] = [];
  // Commits before `slimEnd` have no ops in memory; the checkpoint at `slimEnd` is kept so replays start there.
  private readonly slim = new WeakSet<Commit>();
  private slimEnd = 0;
  private hydrating: Promise<void> | null = null;
  // Work that may replay before `slimEnd` holds off slimming until it is applied.
  private holds = 0;
  // Local commits not in the store yet: nothing is slimmed until the store has every one in full.
  private unsaved = 0;
  // One copy of each repeated string and key: commits read from the store each had their own.
  private readonly strings = new Map<string, string>();
  private readonly keys = new Map<string, Commit["key"]>();

  constructor(
    readonly workspaceId: string,
    private readonly signer: Signer,
    private readonly policy: Policy,
    private readonly store: CommitStore,
    private readonly snapshotLoader?: SnapshotLoader,
    private readonly keepRecent = recentCommits,
  ) {}

  register(manifest: MockManifest): PluginStore {
    this.manifests.set(manifest.name, manifest);
    for (const table of manifest.tables) {
      const key = tableKey(manifest.name, table.name);
      if (!this.tables.has(key)) this.tables.set(key, new Map());
    }
    return new LedgerTables(this, manifest);
  }

  // Loads what this device stored; call after registering every plugin. `beforeCheckpoint` registers the tables only
  // the checkpoint tells of (the workspace's declared plugins), without which it can't be used.
  async load(beforeCheckpoint?: (checkpoint: StoredCheckpoint) => void): Promise<void> {
    const [stored, checkpoint] = await Promise.all([
      this.store.load(this.workspaceId), this.store.loadCheckpoint?.(this.workspaceId) ?? Promise.resolve(null),
    ]);
    this.add(stored);
    for (const [hash, reason] of checkpoint?.refused ?? []) if (reason !== unreadableTables) this.refusedSnapshots.set(hash, reason);
    this.seq = Math.max(-1, ...this.commits.filter((c) => c.replica === this.signer.replica).map((c) => c.seq)) + 1;
    if (checkpoint) beforeCheckpoint?.(checkpoint);
    this.base = this.storedBase(checkpoint);
    this.continueSeq();
    if (checkpoint && await this.restoreCheckpoint(checkpoint)) {
      this.persistedCheckpointIndex = checkpoint.index;
      this.refuseLate();
      await this.replayInSlices(checkpoint.index);
    } else {
      if (checkpoint) {
        console.warn("Workspace checkpoint is invalid; replaying the history.");
        await this.store.deleteCheckpoint?.(this.workspaceId);
      }
      await this.loadBase().catch((e) => {
        console.warn("Workspace snapshot not loaded:", e);
        this.unavailableSnapshots.add(this.base!.commit.hash);
        this.base = null;
      });
      this.refuseLate();
      await this.replayInSlices(this.base?.place ?? 0);
    }
    if (this.bestSnapshot()) void this.settleSnapshots();
  }

  // The base of the stored checkpoint; without one, a snapshot whose earlier history isn't all here (whatever made it
  // the base before still holds). Any other is checked first (`settleSnapshots`).
  private storedBase(checkpoint: StoredCheckpoint | null): Base | null {
    const snapshots = this.commits.filter((commit) => commit.snapshot && !this.refusedSnapshots.has(commit.hash)).sort(compareSnapshots);
    const commit = snapshots.find((c) => c.hash === checkpoint?.base) ?? snapshots.findLast((c) => !this.wholeBefore(c.snapshot!));
    return commit ? { commit, ref: commit.snapshot!, place: this.placeOf(commit.snapshot!), loaded: null } : null;
  }

  // For an app that may be killed without closing its workspaces (a phone's, in the background).
  async saveCheckpointIfBehind(): Promise<void> {
    if ((this.checkpointToStore()?.index ?? this.applied) - (this.persistedCheckpointIndex ?? 0) >= checkpointEvery) await this.flushCheckpoint();
  }

  // Writes the checkpoint the next start begins from (checkpointToStore). Called when closing a workspace.
  async flushCheckpoint(): Promise<void> {
    await this.flush();
    this.applyWaiting();
    if (this.applied > 0 && !this.checkpointToStore()) this.checkpoint(this.applied, true);
    this.cancelCheckpointWrite?.();
    this.cancelCheckpointWrite = null;
    await this.writeCheckpoint();
  }

  // Replays the whole log from the start. Used after tables a plugin registered late (a workspace's declared
  // plugins, loadDeclared) are known: commits to them were rejected at load and are re-checked and applied now.
  async reregister(): Promise<void> {
    if (this.slimEnd > 0 || this.base) {
      this.holds++;
      try {
        await this.hydrate();
        // Its rows are read again with the tables as they are now.
        await this.loadBase(true);
        this.replayAll();
      } finally {
        this.holds--;
      }
      this.slimOld();
    } else this.replayAll();
    this.refusedSnapshots.clear();
    if (this.bestSnapshot()) void this.settleSnapshots();
  }

  private replayAll(): void {
    checked = new WeakMap();
    this.replay(0);
  }

  get me(): number {
    return userNumberOf(this.signer.author);
  }

  get author(): string {
    return this.signer.author;
  }

  get publicKey(): { x: string; y: string } {
    return this.signer.key;
  }

  signPeerProof(text: string): Promise<string> {
    return sign(this.signer.privateKey, text);
  }

  get owner(): number | null {
    return this.genesis ? userNumberOf(this.genesis.author) : null;
  }

  ready(): Promise<void> {
    return this.genesis ? Promise.resolve() : new Promise((resolve) => this.readyWaiters.push(resolve));
  }

  subscribe(listener: (event: ServerEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  subscribeNotices(listener: (notices: HistoryNotice[]) => void): () => void {
    this.noticeListeners.add(listener);
    return () => this.noticeListeners.delete(listener);
  }

  // Signed local commits, for sending to peers.
  onSigned(listener: (commits: Commit[]) => void): () => void {
    this.sent.add(listener);
    return () => this.sent.delete(listener);
  }

  // Changes whenever a commit comes in: lets derived data (members' keys) be kept until then.
  // Whether this device made the commit, rather than another of the member's.
  madeHere(commit: Commit): boolean {
    return commit.replica === this.signer.replica;
  }

  get commitCount(): number {
    return this.commits.length;
  }

  get latestHash(): string | undefined {
    return this.commits.findLast((commit) => commit.hash)?.hash;
  }

  // Every commit in order with whether it was accepted, for the history.
  log(): { commit: Commit; rejected: string | null }[] {
    return this.commits.filter((c) => c.hash).map((commit) => ({ commit, rejected: this.refusal(commit) }));
  }

  async snapshotState(): Promise<StoredCheckpoint> {
    await this.flush();
    this.applyWaiting();
    const anchor = this.commits.at(-1);
    if (!anchor?.hash || !this.genesis?.hash) throw new Error("The workspace history isn't ready to snapshot.");
    await this.loadBase();
    const rejected = new Map<string, string>(this.base?.loaded?.rejected);
    for (const commit of this.commits) {
      const reason = this.rejected.get(commit);
      if (reason) rejected.set(commit.hash, reason);
    }
    return {
      version: 1, index: this.historyLength(), hash: anchor.hash, genesisHash: this.genesis.hash,
      tables: this.serializeTables(this.tables),
      rejected: [...rejected],
    };
  }

  // How many commits there are with the deleted ones, without those that wait for a compaction.
  private historyLength(): number {
    return this.base ? this.base.ref.index + this.commits.length - this.base.place : this.commits.length;
  }

  // The commits up to `ref`'s cutoff that are here.
  private placeOf(ref: SnapshotRef): number {
    const after = this.commits.findIndex((commit) => compareWithCutoff(ref, commit) > 0);
    return after < 0 ? this.commits.length : after;
  }

  private wholeBefore(ref: SnapshotRef): boolean {
    return this.commits.filter((commit) => snapshotPrefixHas(ref, commit)).length === ref.index;
  }

  private lateFor(ref: SnapshotRef, place: number): Commit[] {
    return this.commits.slice(0, place).filter((commit) => !snapshotPrefixHas(ref, commit));
  }

  private refuseLate(): void {
    if (this.base) for (const commit of this.lateFor(this.base.ref, this.base.place)) this.rejected.set(commit, lateReason);
  }

  // Whether commits the base stands for are still here (`compactSnapshot` deletes them).
  holdsCompacted(): boolean {
    const { base } = this;
    return !!base && this.commits.slice(0, base.place).some((commit) => commit.server !== "" && snapshotPrefixHas(base.ref, commit));
  }

  // Changes that arrived after the history before them was compacted, for the next compaction to add.
  lateCommits(): Commit[] {
    return this.base ? this.lateFor(this.base.ref, this.base.place) : [];
  }

  // The commits a compaction would leave out, so how far the history has grown past the last one.
  get sinceCompaction(): number {
    return this.commits.length - (this.base?.place ?? 0);
  }

  async stateAt(index: number): Promise<StoredCheckpoint> {
    await this.flush();
    this.applyWaiting();
    if (!Number.isSafeInteger(index) || index < 1 || index > this.commits.length)
      throw new RangeError("History position is outside the workspace log.");
    const { base } = this;
    const fromBase = !!base && index >= base.place;
    if (base && !fromBase && !this.wholeBefore(base.ref)) throw new RangeError("The history this far back was compacted.");
    if (fromBase) await this.loadBase();
    const commits = await this.inFull(this.commits.slice(fromBase ? base.place : 0, index).filter((commit) => this.rejected.get(commit) !== lateReason));
    const scratch = await this.applyAside(fromBase ? base.loaded!.tables : null, commits);
    const anchor = this.commits[index - 1];
    return {
      version: 1, index, hash: anchor.hash, genesisHash: this.genesis!.hash, tables: this.serializeTables(scratch.tables),
      rejected: [...scratch.rejected].map(([commit, reason]) => [commit.hash, reason]),
    };
  }

  // The tables after `commits` on top of `start` (none: from the workspace's first commit), worked out aside in slices.
  private async applyAside(start: Tables | null, commits: Commit[]): Promise<Ledger> {
    const scratch = new Ledger(this.workspaceId, this.signer, this.policy, { load: async () => [], add: async () => {} });
    for (const manifest of this.manifests.values()) scratch.register(manifest);
    if (start) {
      scratch.genesis = this.genesisCommit();
      for (const [key, rows] of start) scratch.tables.set(key, new Map(rows));
    }
    const slices = createSlices();
    for (const commit of commits) {
      scratch.applyCommit(commit, new Map());
      if (slices.due()) await slices.rest();
    }
    return scratch;
  }

  private genesisCommit(): Commit | null {
    return this.commits.find((commit) => commit.server === "") ?? null;
  }

  snapshotForBootstrap(): AcceptedSnapshot | null {
    const { base } = this;
    return base && { commit: base.commit, index: this.commits.indexOf(base.commit), ref: base.ref };
  }

  // Why a commit in the log was refused, or null when it applied.
  refusal(commit: Commit): string | null {
    return this.rejected.get(commit) ?? this.refusedSnapshots.get(commit.hash)
      ?? (this.unavailableSnapshots.has(commit.hash) ? "The snapshot's data isn't on this device yet." : null);
  }

  // A snapshot's state from this device's store, through the loader the ledger was made with (the app's content store
  // or a node's), or null when it isn't here or isn't valid. The ledger itself never reads any store.
  readSnapshot(ref: SnapshotRef): Promise<StoredCheckpoint | null> {
    return this.snapshotLoader?.(ref) ?? Promise.resolve(null);
  }

  // Snapshots whose state wasn't on this device yet (a joiner that couldn't fetch it in time keeps only what came after
  // the snapshot) are taken up once it is. Returns whether one was. Before, such a member stayed without the workspace's
  // data for good (mesh-test s12).
  retrySnapshots(): Promise<boolean> {
    return this.settleSnapshots();
  }

  // Whether a snapshot this device needs still lacks its state (see retrySnapshots).
  waitingForSnapshot(): boolean {
    const { base } = this;
    return this.commits.some((commit) => this.unavailableSnapshots.has(commit.hash) && (!base || compareSnapshots(commit, base.commit) > 0));
  }

  // The best snapshot to start from that isn't the base yet.
  private bestSnapshot(skip?: Set<string>): Commit | null {
    let best = this.base?.commit ?? null;
    for (const commit of this.commits) {
      if (!commit.snapshot || !commit.hash || skip?.has(commit.hash) || this.refusedSnapshots.has(commit.hash)) continue;
      if (best && compareSnapshots(commit, best) <= 0) continue;
      if (this.rejected.has(commit) && this.wholeBefore(commit.snapshot)) continue;
      best = commit;
    }
    return best === this.base?.commit ? null : best;
  }

  // Makes the best snapshot the base. With all the history before its cutoff here, its state has to be what that history
  // gives; without it, its signer has to be allowed to make it. Resolves with whether there is a new base.
  settleSnapshots(loader: SnapshotLoader | undefined = this.snapshotLoader): Promise<boolean> {
    return this.alone(async () => {
      const skip = new Set<string>();
      let changed = false;
      for (let commit = this.bestSnapshot(skip); commit; commit = this.bestSnapshot(skip)) {
        const refused = await this.takeSnapshot(commit, loader);
        if (refused === null) changed = true;
        else if (refused) this.refusedSnapshots.set(commit.hash, refused);
        else skip.add(commit.hash);
      }
      return changed;
    });
  }

  // One change of the base, or of what lies before it, at a time.
  private alone<T>(run: () => Promise<T>): Promise<T> {
    const done = this.settling.then(run);
    this.settling = done.catch((e) => console.warn("Workspace history not compacted:", e));
    return done;
  }

  // This device's next commit comes after those of its own the base stands for.
  private continueSeq(): void {
    this.seq = Math.max(this.seq, (this.base?.ref.vector[this.signer.replica] ?? -1) + 1);
  }

  // Null once it is the base, "" when its state isn't here, else why it is refused.
  private async takeSnapshot(commit: Commit, loader: SnapshotLoader | undefined): Promise<string | null> {
    const ref = commit.snapshot!;
    const state = this.snapshotStates.get(commit.hash) ?? await loader?.(ref).catch((e) => {
      console.warn("Workspace snapshot not loaded:", e);
      return null;
    }) ?? null;
    const whole = this.wholeBefore(ref);
    if (!state) {
      if (!whole) this.unavailableSnapshots.add(commit.hash);
      return "";
    }
    this.snapshotStates.set(commit.hash, state);
    this.unavailableSnapshots.delete(commit.hash);
    this.applyWaiting();
    // The state alone can't vouch for its signer on a device that has some of the history itself.
    const joining = !this.base && !this.commits.some((c) => c.server !== "" && snapshotPrefixHas(ref, c));
    if (!whole && !joining && this.rejected.has(commit)) {
      this.unavailableSnapshots.add(commit.hash);
      return "";
    }
    const tables = await this.snapshotTables((await this.inFull([commit]))[0], state);
    if (typeof tables === "string") return tables;
    if (whole && !this.ownSnapshots.has(commit.hash) && !(await sameTables(tables, (await this.replayBefore(ref)).tables)))
      return "Snapshot tables don't match the signed history at its cutoff.";
    await this.rebase({ commit, ref, place: 0, loaded: { tables, rejected: state.rejected } }, whole);
    // Read again from the store when it is needed; without one it is kept.
    if (this.snapshotLoader) this.snapshotStates.clear();
    return null;
  }

  // The state's rows, or why the snapshot can't be used.
  private async snapshotTables(commit: Commit, state: StoredCheckpoint): Promise<Tables | string> {
    const ref = commit.snapshot!;
    if (!recordsSnapshot(replayCommit(commit))) return "Snapshot metadata doesn't match its signed payload.";
    const anchor = this.commits.find((c) => c.hash === ref.hash);
    if (anchor && compareWithCutoff(ref, anchor) !== 0) return "Snapshot data or its signed cutoff is invalid.";
    if (ref.genesisHash !== this.genesisCommit()?.hash || state.version !== 1 || state.index !== ref.index || state.hash !== ref.hash
      || state.genesisHash !== ref.genesisHash || !Array.isArray(state.rejected)
      || state.rejected.some((entry) => !Array.isArray(entry) || entry.length !== 2 || entry.some((text) => typeof text !== "string")))
      return "Snapshot data or its signed cutoff is invalid.";
    const tables = await this.decodeTables(state.tables);
    if (!tables) return unreadableTables;
    const current = this.tables;
    const { genesis } = this;
    this.tables = new Map([...tables].map(([key, rows]) => [key, new Map(rows)]));
    this.genesis = this.genesisCommit();
    try {
      for (const op of replayCommit(commit).ops) {
        const reason = this.applyOp(op, commit.author, "workspace.snapshot", { action: commit.action, time: commit.time, ops: [], undo: [], changed: new Map() });
        if (reason) return reason;
      }
      return tables;
    } finally {
      this.tables = current;
      this.genesis = genesis;
    }
  }

  // The tables this device's own commits give at `ref`'s cutoff.
  private async replayBefore(ref: SnapshotRef): Promise<Ledger> {
    const { base } = this;
    const fromBase = !!base && covers(ref.vector, base.ref.vector)
      && !this.lateFor(base.ref, base.place).some((commit) => snapshotPrefixHas(ref, commit));
    if (fromBase) await this.loadBase();
    const commits = this.commits.slice(fromBase ? base.place : 0).filter((commit) => snapshotPrefixHas(ref, commit));
    return this.applyAside(fromBase ? base.loaded!.tables : null, await this.inFull(commits));
  }

  private async loadBase(again = false): Promise<void> {
    const { base } = this;
    if (!base || (base.loaded && !again)) return;
    const state = this.snapshotStates.get(base.commit.hash) ?? await this.readSnapshot(base.ref);
    const tables = state ? await this.snapshotTables((await this.inFull([base.commit]))[0], state) : "It isn't on this device.";
    if (!state || typeof tables === "string") throw new Error(`The workspace snapshot the history starts from can't be used. ${tables}`);
    base.loaded = { tables, rejected: state.rejected };
  }

  // Starts the log from `next`. The tables stay as they are when the same commits apply as before; else what comes after
  // the cutoff is applied again aside, and taken over once nothing came in between.
  private async rebase(next: Base, whole: boolean): Promise<void> {
    this.holds++;
    try {
      this.applyWaiting();
      next.place = this.placeOf(next.ref);
      const late = this.lateFor(next.ref, next.place);
      const lateNow = new Set(this.lateCommits());
      if (whole && late.length === lateNow.size && late.every((commit) => lateNow.has(commit))) {
        this.base = next;
        this.checkpoints = this.checkpoints.filter((checkpoint) => checkpoint.index >= next.place);
        this.slimEnd = this.slimEnd < next.place ? 0 : this.slimEnd;
      } else {
        await this.hydrate();
        let rest: Commit[] = [];
        let aside: Ledger | null = null;
        for (let attempt = 0; attempt < 3 && !aside; attempt++) {
          this.applyWaiting();
          next.place = this.placeOf(next.ref);
          rest = this.commits.slice(next.place);
          const applied = await this.applyAside(next.loaded!.tables, rest);
          if (this.placeOf(next.ref) === next.place && rest.every((commit, i) => this.commits[next.place + i] === commit)) aside = applied;
        }
        this.takeBase(next, rest, aside);
      }
    } finally {
      this.holds--;
    }
    this.persistedCheckpointIndex = null;
    if (this.checkpoints.length > 0) this.scheduleCheckpointWrite();
    this.slimOld();
  }

  private takeBase(next: Base, rest: Commit[], aside: Ledger | null): void {
    const previousRejected = new Map(this.rejected);
    const before = this.tables;
    next.place = this.placeOf(next.ref);
    this.base = next;
    this.continueSeq();
    this.slimEnd = 0;
    this.checkpoints = [];
    const reasons = new Map(next.loaded!.rejected);
    this.rejected.clear();
    for (const commit of this.commits.slice(0, next.place)) if (reasons.has(commit.hash)) this.rejected.set(commit, reasons.get(commit.hash)!);
    this.refuseLate();
    if (aside) {
      this.tables = aside.tables;
      for (const [commit, reason] of aside.rejected) this.rejected.set(commit, reason);
      this.clashes = aside.clashes;
      this.applied = next.place + rest.length;
    } else {
      this.tables = copyTables(next.loaded!.tables);
      this.applied = next.place;
    }
    this.genesis = this.genesisCommit();
    this.readyWaiters.splice(0).forEach((resolve) => resolve());
    this.dirty = null;
    for (let i = this.applied; i < this.commits.length; i++) this.applyCommit(this.commits[i], new Map());
    this.applied = this.commits.length;
    this.checkpoint(this.applied, true);
    this.emit(diff(before, this.tables));
    this.redoClashes();
    this.publishHistoryNotices(previousRejected, next.place);
  }

  // What a snapshot that keeps the newest `keep` commits out holds, or null when there is nothing to compact. Changes that
  // came late go in their place: `archive` gives the history from before the first of them.
  cut(keep: number, archive: (first: Commit, base: SnapshotRef) => Promise<ArchivedHistory>): Promise<HistoryCut | null> {
    return this.alone(() => this.cutNow(keep, archive));
  }

  private async cutNow(keep: number, archive: (first: Commit, base: SnapshotRef) => Promise<ArchivedHistory>): Promise<HistoryCut | null> {
    if (this.bestSnapshot()) throw new Error("The workspace's newest snapshot isn't on this device yet.");
    await this.flush();
    this.applyWaiting();
    this.holds++;
    try {
      await this.loadBase();
      const { base } = this;
      const place = base?.place ?? 0;
      const vector = this.vector();
      const complete = (commit: Commit) => commit.seq <= (vector[commit.replica] ?? -1);
      const late = this.lateCommits().filter(complete);
      // Never past a commit whose replica has one missing before it.
      const gap = this.commits.findIndex((commit, i) => i >= place && !complete(commit));
      const end = Math.max(place, Math.min(this.commits.length - keep, gap < 0 ? Infinity : gap));
      if (end === place && late.length === 0) return null;
      const fresh = this.commits.slice(place, end);
      const cutVector = { ...base?.ref.vector };
      for (const commit of [...late, ...fresh]) cutVector[commit.replica] = Math.max(cutVector[commit.replica] ?? -1, commit.seq);
      if (this.commits.slice(end).some((commit) => commit.seq <= (cutVector[commit.replica] ?? -1)))
        throw new Error("A device's changes aren't in order, so the history can't be compacted here.");
      const anchor = fresh.at(-1);
      const order = anchor ? { clock: anchor.clock, author: anchor.author, replica: anchor.replica, seq: anchor.seq } : base!.ref.order;
      const hash = anchor?.hash ?? base!.ref.hash;
      const index = (base?.ref.index ?? 0) + late.length + fresh.length;
      const added = await this.inFull([...late, ...fresh]);
      const history = late.length ? await archive(late[0], base!.ref) : null;
      const commits = history ? [...history.commits, ...added].sort(compareCommits) : added;
      const start = history ? history.start && await this.decodeTables(history.start.tables) : base?.loaded!.tables ?? null;
      if (history?.start && !start) throw new Error("The archive's data can't be read here.");
      const aside = await this.applyAside(start, commits);
      const rejected = new Map(history ? history.start?.rejected : base?.loaded!.rejected);
      for (const [commit, reason] of aside.rejected) rejected.set(commit.hash, reason);
      return {
        state: {
          version: 1, index, hash, genesisHash: this.genesisCommit()!.hash, tables: this.serializeTables(aside.tables), rejected: [...rejected],
        },
        // Copies, since the log drops the ops of its old commits (`slimOld`) while these are still being stored.
        base: base?.ref ?? null, order, vector: cutVector, commits: commits.map((commit) => ({ ...commit })), history,
      };
    } finally {
      this.holds--;
    }
  }

  // Deletes the commits the base's state stands for. Only for when its archive is safe somewhere else.
  // `expected`: the snapshot whose archive that was found out for.
  compactSnapshot(expected = this.base?.commit.hash): Promise<number> {
    return this.alone(() => this.compactNow(expected));
  }

  private async compactNow(expected: string | undefined): Promise<number> {
    if (this.base?.commit.hash !== expected) return 0;
    await this.flush();
    this.applyWaiting();
    if (!this.base?.ref.archiveContent) throw new Error("A verified snapshot archive is required before compaction.");
    await this.loadBase();
    const { base } = this;
    const removed = new Set(this.commits.slice(0, base.place).filter((commit) => commit.server !== "" && snapshotPrefixHas(base.ref, commit)));
    if (!removed.size) return 0;
    const kept = this.commits.filter((commit) => !removed.has(commit));
    this.commits.length = 0;
    for (const commit of kept) this.commits.push(commit);
    for (const commit of removed) {
      this.hashes.delete(commit.hash);
      this.sigs.delete(commit.sig);
      this.rejected.delete(commit);
    }
    this.slimEnd = this.slimEnd > base.place ? this.slimEnd - removed.size : 0;
    base.place -= removed.size;
    this.applied -= removed.size;
    if (this.dirty !== null) this.dirty -= removed.size;
    for (const checkpoint of this.checkpoints) checkpoint.index -= removed.size;
    this.persistedCheckpointIndex = null;
    await this.store.compact?.(this.workspaceId, [...removed].map((commit) => commit.hash));
    await this.store.deleteCheckpoint?.(this.workspaceId);
    await this.flushCheckpoint();
    return removed.size;
  }

  // Highest seq per replica with nothing missing below it. An active snapshot holds everything up to its vector, so
  // the count goes on from there: a member that started from a snapshot has only the commits after it, and counting
  // from 0 left it short forever (peers sent it the same commits again at every hello, and it never caught up).
  vector(): Record<string, number> {
    const seqs = new Map<string, Set<number>>();
    for (const c of this.commits) if (c.hash) (seqs.get(c.replica) ?? seqs.set(c.replica, new Set()).get(c.replica)!).add(c.seq);
    const vector: Record<string, number> = {};
    for (const replica of new Set([...seqs.keys(), ...Object.keys(this.base?.ref.vector ?? {})])) {
      const set = seqs.get(replica);
      let n = this.base?.ref.vector[replica] ?? -1;
      while (set?.has(n + 1)) n++;
      vector[replica] = n;
    }
    return vector;
  }

  // Signed commits the holder of `vector` is missing, in full.
  missing(vector: Record<string, number>, fullHistory = false): Promise<Commit[]> {
    return this.inFull(this.missingCommits(vector, fullHistory));
  }

  private missingCommits(vector: Record<string, number>, fullHistory: boolean): Commit[] {
    const genesis = this.genesisCommit();
    const onlyGenesis = Object.entries(vector).every(([replica, seq]) =>
      replica === genesis?.replica ? seq <= genesis.seq : seq < 0);
    if (!fullHistory && this.base && onlyGenesis && genesis) {
      const { commit: snapshot, ref } = this.base;
      const lacks = (commit: Commit) => !!commit.hash && commit.seq > (vector[commit.replica] ?? -1);
      return [genesis, ...[snapshot].filter(lacks),
        ...this.commits.filter((commit) => commit !== snapshot && !snapshotPrefixHas(ref, commit) && lacks(commit))];
    }
    return this.commits.filter((c) => c.hash && c.seq > (vector[c.replica] ?? -1));
  }

  // Commits from a peer: checked, stored, applied. Returns how many were new.
  async receive(raw: unknown[]): Promise<number> {
    return (await this.accept(raw)).length;
  }

  // Like `receive`, returning the new commits.
  // Members pass every new commit on, so copies of one commit arrive from several members at once. Copies of a commit
  // already in the log or still being checked and stored here are dropped before checking (by signature), so each
  // commit is new, and passed on, only once. A copy that fails the check doesn't block a genuine one arriving later.
  // Batches are checked at once but stored and applied in the order they came in (`acceptTurn`): a catch-up comes in
  // log order, and applied in the order their checks finished, a batch landing before ones already applied made the
  // log replay from there, from commit 0 when no checkpoint was that early. A joiner taking a 17k-commit history in 89
  // batches at once replayed it 3 times and had no data for 5 s (mesh-test JOIN-REPORT.md).
  async accept(raw: unknown[], loadSnapshot: SnapshotLoader | undefined = this.snapshotLoader): Promise<Commit[]> {
    const claimed: string[] = [];
    const candidates = raw.filter((r) => {
      const sig = sigOf(r);
      if (sig === null) return true;
      if (this.sigs.has(sig) || this.inflight.has(sig)) return false;
      this.inflight.add(sig);
      claimed.push(sig);
      return true;
    });
    if (candidates.length === 0) return [];
    const turn = this.acceptTurn;
    let done!: () => void;
    this.acceptTurn = new Promise((resolve) => (done = resolve));
    const fresh: Commit[] = [];
    try {
      const verified = await verifyCommits(candidates);
      await turn;
      for (const commit of verified) {
        if (!commit || this.hashes.has(commit.hash)) continue;
        if (commit.server !== this.workspaceId && !(commit.server === "" && (await workspaceIdOf(commit)) === this.workspaceId)) continue;
        fresh.push(commit);
      }
      if (fresh.length === 0) return [];
      // A device with the history before the cutoff takes the snapshot later, without holding up what comes next.
      const vector = this.vector();
      for (const commit of fresh) {
        if (!commit.snapshot || covers(vector, commit.snapshot.vector)) continue;
        const state = await loadSnapshot?.(commit.snapshot) ?? null;
        if (state) this.snapshotStates.set(commit.hash, state);
      }
      this.holds++;
      try {
        const replayed = fresh.filter((commit) => !this.base || compareWithCutoff(this.base.ref, commit) > 0);
        if (this.slimEnd > 0 && replayed.some((commit) => compareCommits(commit, this.commits[this.slimEnd]) < 0)) await this.hydrate();
        const oldest = this.checkpoints[0];
        if (this.base && (!oldest || replayed.some((commit) => compareCommits(commit, this.commits[oldest.index - 1]) < 0))) await this.loadBase();
        await this.store.add(this.workspaceId, fresh);
        await this.integrate(fresh);
        // Without the history before it, nothing works until it is the base.
        if (fresh.some((commit) => commit.snapshot && !covers(vector, commit.snapshot.vector))) await this.settleSnapshots(loadSnapshot);
      } finally {
        this.holds--;
      }
      this.slimOld();
    } finally {
      done();
      for (const sig of claimed) this.inflight.delete(sig);
    }
    if (fresh.some((commit) => commit.snapshot) && this.bestSnapshot()) await this.settleSnapshots(loadSnapshot);
    return fresh;
  }

  // Runs one request's writes as one commit.
  transact<T>(action: string, run: () => T, snapshot?: { ref: SnapshotRef; state: StoredCheckpoint }): T {
    if (this.pending) return run();
    // A local change applies on top of everything received.
    this.applyWaiting();
    if ((action === "workspace.snapshot") !== !!snapshot)
      throw new AccessDenied("A signed workspace snapshot must include its verified cutoff and data.");
    if (snapshot && (snapshot.state.index !== snapshot.ref.index || snapshot.state.hash !== snapshot.ref.hash))
      throw new AccessDenied("The snapshot's data doesn't match its cutoff.");
    this.pending = { action, time: Date.now(), ops: [], undo: [], changed: new Map(), ...(snapshot ? { snapshot } : {}) };
    try {
      const result = run();
      this.finish();
      return result;
    } catch (e) {
      this.rollback();
      throw e;
    }
  }

  // Like `transact`, for a bot this device's account hosts: the commit says `as`, and every member checks it against
  // the bot's own roles and rows, not the host's.
  transactAs<T>(as: number, action: string, run: () => T, forMember?: number): T {
    if (this.pending) return run();
    return this.transact(action, () => {
      this.pending!.as = as;
      if (forMember !== undefined) this.pending!.for = forMember;
      return run();
    });
  }

  // Waits until every local commit so far is signed and stored.
  flush(): Promise<void> {
    return this.signing;
  }

  write(op: Op): void {
    if (!this.pending) {
      this.transact(`${op.ext}.write`, () => this.write(op));
      return;
    }
    if (!this.genesis) throw new AccessDenied("Still waiting for the workspace's data from its members.");
    const reason = this.applyOp(op, this.signer.author, this.pending.action, this.pending, this.pending.as);
    if (reason) throw new AccessDenied(reason);
    this.pending.ops.push(op);
  }

  manifest(ext: string): MockManifest | undefined {
    return this.manifests.get(ext);
  }

  allManifests(): MockManifest[] {
    return [...this.manifests.values()];
  }

  has(ext: string, table: string, id: number): boolean {
    return this.tables.get(tableKey(ext, table))?.has(id) ?? false;
  }

  select(ext: string, table: string, where: Record<string, ApiValue>): JsonRow[] {
    const rows = this.tables.get(tableKey(ext, table));
    if (!rows) return [];
    const { id: wanted, ...others } = where;
    const conditions = Object.entries(others);
    const matches = (row: { values: Record<string, ApiValue> }) => conditions.every(([column, value]) => (row.values[column] ?? null) === value);
    if (wanted !== undefined) {
      const row = rows.get(wanted as number);
      return row && matches(row) ? [{ id: wanted as number, ...row.values }] : [];
    }
    const found: JsonRow[] = [];
    for (const [id, row] of rows) if (matches(row)) found.push({ id, ...row.values } as JsonRow);
    return found.sort((a, b) => a.id - b.id);
  }

  selectAmong(ext: string, table: string, column: string, values: ReadonlySet<ApiValue>): JsonRow[] {
    const found: JsonRow[] = [];
    for (const [id, row] of this.tables.get(tableKey(ext, table)) ?? [])
      if (values.has(column === "id" ? id : row.values[column] ?? null)) found.push({ id, ...row.values } as JsonRow);
    return found.sort((a, b) => a.id - b.id);
  }

  // The first commit of a new workspace, made by its owner. The workspace id is derived from it.
  static async createGenesis(signer: Signer): Promise<{ workspaceId: string; genesis: Commit }> {
    const genesis = await signCommit({
      server: "", author: signer.author, key: signer.key, replica: signer.replica, seq: 0, clock: 0,
      time: Date.now(), action: genesisAction, ops: [],
    }, signer.privateKey);
    return { workspaceId: await workspaceIdOf(genesis), genesis };
  }

  // For a workspace made on this device: stores the genesis before anything else.
  async adopt(genesis: Commit): Promise<void> {
    await this.store.add(this.workspaceId, [genesis]);
    this.add([genesis]);
    this.applyWaiting(0);
    this.seq = Math.max(this.seq, genesis.replica === this.signer.replica ? genesis.seq + 1 : 0);
  }

  private add(commits: Commit[]): number {
    let first = this.commits.length;
    for (const commit of commits) {
      if (this.hashes.has(commit.hash)) continue;
      this.intern(commit);
      this.hashes.add(commit.hash);
      this.sigs.add(commit.sig);
      this.clock = Math.max(this.clock, commit.clock);
      // Own commits from an earlier copy (left and joined again, a restored backup): never sign a seq peers have.
      if (commit.replica === this.signer.replica) this.seq = Math.max(this.seq, commit.seq + 1);
      let i = this.commits.length;
      while (i > 0 && compareCommits(this.commits[i - 1], commit) > 0) i--;
      this.commits.splice(i, 0, commit);
      if (i < this.slimEnd) this.slimEnd++;
      if (this.base && compareWithCutoff(this.base.ref, commit) <= 0) {
        this.addBeforeBase(commit);
        first++;
      } else first = Math.min(first, i);
    }
    return first;
  }

  // A commit from before the base's cutoff applies nothing: the base has it already, or it waits for the next compaction.
  private addBeforeBase(commit: Commit): void {
    this.base!.place++;
    this.applied++;
    if (this.dirty !== null) this.dirty++;
    for (const checkpoint of this.checkpoints) checkpoint.index++;
    if (!snapshotPrefixHas(this.base!.ref, commit)) this.rejected.set(commit, lateReason);
    this.persistedCheckpointIndex = null;
    if (this.checkpoints.length > 0) this.scheduleCheckpointWrite();
  }

  // New commits at the end apply at once; ones that sort before applied ones wait `coalesceMs` for more, then replay
  // once from the earliest. Resolves when they are applied.
  private integrate(commits: Commit[]): Promise<void> {
    const first = this.add(commits);
    if (this.dirty === null && first >= this.applied) {
      this.applyFrom(this.applied);
      return Promise.resolve();
    }
    this.dirty = Math.min(this.dirty ?? first, first);
    this.dirtyTimer ??= setTimeout(() => this.applyWaiting(), coalesceMs);
    return new Promise((resolve) => this.dirtyWaiters.push(resolve));
  }

  // Applies commits added but not applied yet (`dirty`, or `from`).
  private applyWaiting(from: number | null = null) {
    clearTimeout(this.dirtyTimer);
    this.dirtyTimer = undefined;
    const start = Math.min(this.dirty ?? Infinity, from ?? Infinity);
    this.dirty = null;
    try {
      if (start < this.applied) this.replay(start, true);
      else if (this.applied < this.commits.length) this.applyFrom(this.applied);
    } finally {
      this.dirtyWaiters.splice(0).forEach((resolve) => resolve());
    }
  }

  private applyFrom(start: number) {
    const previousRejected = new Map(this.rejected);
    const changed: Changes = new Map();
    for (let i = start; i < this.commits.length; i++) {
      this.applyCommit(this.commits[i], changed);
      this.checkpoint(i + 1);
    }
    this.applied = this.commits.length;
    this.emit(changed);
    this.redoClashes();
    this.publishHistoryNotices(previousRejected, start);
    this.slimOld();
  }

  // Replays the log from `start` (its place changed: a commit landed there), beginning at the closest checkpoint at
  // or before it. Only rows the replayed commits touch can differ, so only those are compared for the events.
  private replay(start = 0, notify = false) {
    const { before, from, previousRejected } = this.startReplay(start);
    for (let i = from; i < this.commits.length; i++) {
      this.applyCommit(this.commits[i], new Map());
      this.checkpoint(i + 1);
    }
    this.finishReplay(before, from);
    if (notify) this.publishHistoryNotices(previousRejected, start);
    this.slimOld();
  }

  // The replay of `load`, giving way to the page between slices: nothing else uses the ledger until it is loaded.
  private async replayInSlices(start: number): Promise<void> {
    const { before, from } = this.startReplay(start);
    const slices = createSlices();
    for (let i = from; i < this.commits.length; i++) {
      this.applyCommit(this.commits[i], new Map());
      this.checkpoint(i + 1);
      if (slices.due()) await slices.rest();
    }
    this.finishReplay(before, from);
    this.slimOld();
  }

  // Puts the tables back to the closest checkpoint at or before `start`, or to the base.
  private startReplay(place: number): { before: Tables; from: number; previousRejected: Map<Commit, string> } {
    const start = Math.max(place, this.base?.place ?? 0);
    const base = this.checkpoints.findLast((c) => c.index <= start)
      ?? (this.base && { index: this.base.place, tables: this.base.loaded?.tables, genesis: this.genesisCommit() });
    if (start < this.slimEnd || (base && !base.tables)) throw new Error("The workspace's older history isn't loaded for this replay.");
    const previousRejected = new Map(this.rejected);
    if (this.persistedCheckpointIndex !== null && start < this.persistedCheckpointIndex) {
      this.persistedCheckpointIndex = null;
      this.clearStoredCheckpoint();
    }
    const before = this.tables;
    this.checkpoints = this.checkpoints.filter((c) => c.index <= start);
    const from = base?.index ?? 0;
    this.tables = base ? copyTables(base.tables!) : new Map();
    for (const key of before.keys()) if (!this.tables.has(key)) this.tables.set(key, new Map());
    this.genesis = base?.genesis ?? null;
    for (let i = from; i < this.commits.length; i++) this.rejected.delete(this.commits[i]);
    return { before, from, previousRejected };
  }

  private finishReplay(before: Tables, from: number): void {
    this.applied = this.commits.length;
    // The replay dropped the stored checkpoint: without a new one, the next start replays everything.
    if (this.persistedCheckpointIndex === null && this.applied >= checkpointEvery) {
      if (this.checkpoints.length === 0) this.checkpoint(this.applied, true);
      else this.scheduleCheckpointWrite();
    }
    const touched = new Map<string, Set<number>>();
    for (let i = from; i < this.commits.length; i++)
      for (const op of replayCommit(this.commits[i]).ops) {
        const key = tableKey(op.ext, op.table);
        (touched.get(key) ?? touched.set(key, new Set()).get(key)!).add(op.id);
      }
    this.emit(from === 0 ? diff(before, this.tables) : diffRows(before, this.tables, touched));
    this.redoClashes();
  }

  private intern(commit: Commit): void {
    const one = (text: string) => {
      const known = this.strings.get(text);
      if (known !== undefined) return known;
      this.strings.set(text, text);
      return text;
    };
    commit.server = one(commit.server);
    commit.author = one(commit.author);
    commit.replica = one(commit.replica);
    commit.action = one(commit.action);
    const key = this.keys.get(commit.author);
    if (key && key.x === commit.key.x && key.y === commit.key.y) commit.key = key;
    else if (!key) this.keys.set(commit.author, commit.key);
    this.internOps(commit.ops, one);
  }

  private internOps(ops: Op[], one = (text: string) => this.strings.get(text) ?? text): void {
    for (const op of ops) {
      op.ext = one(op.ext);
      op.table = one(op.table);
      op.kind = one(op.kind) as Op["kind"];
    }
  }

  // Drops the ops of commits before the newest checkpoint at least `keepRecent` commits back; that checkpoint stays.
  private slimOld(): void {
    this.thinCheckpoints(this.applied);
    if (!this.store.copies || this.unsaved > 0 || this.holds > 0 || this.dirty !== null || this.pending) return;
    const limit = this.applied - this.keepRecent;
    const base = this.checkpoints.findLast((checkpoint) => checkpoint.index <= limit);
    if (!base || base.index <= this.slimEnd) return;
    for (let i = this.slimEnd; i < base.index; i++) {
      const commit = this.commits[i];
      if (commit.server === "" || commit.ops.length === 0) continue;
      commit.ops = noOps;
      this.slim.add(commit);
    }
    this.slimEnd = base.index;
  }

  // Puts the ops of slimmed commits back from the store, for a replay before `slimEnd`.
  private hydrate(): Promise<void> {
    if (this.slimEnd === 0) return Promise.resolve();
    this.hydrating ??= (async () => {
      const stored = new Map((await this.store.load(this.workspaceId)).map((commit) => [commit.hash, commit]));
      for (const commit of this.commits) {
        if (!this.slim.has(commit)) continue;
        const full = stored.get(commit.hash);
        if (!full) throw new Error(`Commit ${commit.hash.slice(0, 8)} is missing from this device's store.`);
        this.internOps(full.ops);
        commit.ops = full.ops;
        this.slim.delete(commit);
      }
      this.slimEnd = 0;
    })().finally(() => (this.hydrating = null));
    return this.hydrating;
  }

  // The given commits with their ops: slimmed ones are read from the store (copies; the log stays slim).
  async inFull(commits: Commit[]): Promise<Commit[]> {
    if (!commits.some((commit) => this.slim.has(commit))) return commits;
    const stored = new Map((await this.store.load(this.workspaceId)).map((commit) => [commit.hash, commit]));
    return commits.map((commit) => (this.slim.has(commit) ? stored.get(commit.hash) ?? commit : commit));
  }

  // `log()` with every commit's ops, for the history view, undo and snapshot archives.
  async fullLog(): Promise<{ commit: Commit; rejected: string | null }[]> {
    const log = this.log();
    const full = await this.inFull(log.map((entry) => entry.commit));
    return log.map((entry, i) => ({ commit: full[i], rejected: entry.rejected }));
  }

  private publishHistoryNotices(previousRejected: Map<Commit, string>, start: number): void {
    const notices: HistoryNotice[] = [];
    for (const [commit, reason] of this.rejected) {
      if (commit.author !== this.signer.author || previousRejected.has(commit)) continue;
      const key = `rejected:${commit.hash}`;
      if (this.sentNotices.has(key)) continue;
      this.sentNotices.add(key);
      const channelId = commit.ops.map((op) => {
        const row = this.tables.get(tableKey(op.ext, op.table))?.get(op.id);
        return op.values?.channel_id ?? row?.values.channel_id;
      }).find((id) => typeof id === "number");
      notices.push({
        kind: "rejected", commit, fields: [], channelId: typeof channelId === "number" ? channelId : null, reason,
      });
    }

    // Only rows others just changed can be overwritten, which spares going through every own change for each new one.
    const rowKey = (op: Op) => `${tableKey(op.ext, op.table)}/${op.id}`;
    const changedByOthers = new Set<string>();
    for (let i = start; i < this.commits.length; i++) {
      const commit = this.commits[i];
      if (commit.author === this.signer.author || this.rejected.has(commit)) continue;
      for (const op of replayCommit(commit).ops) changedByOthers.add(rowKey(op));
    }

    const lastOwn = new Map<string, { commit: Commit; value: ApiValue | undefined; channelId: number | null }>();
    const overwritten = new Map<string, { own: Commit; by: Commit; field: string; channelId: number | null }>();
    const fieldKey = (op: Op, field: string) => `${rowKey(op)}/${field}`;
    for (let i = changedByOthers.size ? 0 : this.commits.length; i < this.commits.length; i++) {
      const commit = this.commits[i];
      if (!commit.ops.length || this.rejected.has(commit)) continue;
      const own = commit.author === this.signer.author;
      if (!own && i < start) continue;
      for (const op of replayCommit(commit).ops) {
        if (!changedByOthers.has(rowKey(op))) continue;
        const row = this.tables.get(tableKey(op.ext, op.table))?.get(op.id);
        const channelId = typeof op.values?.channel_id === "number" ? op.values.channel_id
          : typeof row?.values.channel_id === "number" ? row.values.channel_id : null;
        const fields = op.kind === "delete" ? ["$row"]
          : op.kind === "insert" ? [...Object.keys(op.values ?? {}), "$row"]
            : Object.keys(op.values ?? {});
        for (const field of fields) {
          const key = fieldKey(op, field);
          if (own) {
            lastOwn.set(key, {
              commit, value: field === "$row" ? (op.kind === "delete" ? undefined : true) : op.values?.[field], channelId,
            });
            overwritten.delete(key);
          } else {
            const previous = lastOwn.get(key);
            if (previous) overwritten.set(key, { own: previous.commit, by: commit, field, channelId: previous.channelId ?? channelId });
          }
        }
      }
    }
    for (const [key, item] of overwritten) {
      const [ext, table, idText, ...fieldParts] = key.split("/");
      const field = fieldParts.join("/");
      if (!ext || !table || !idText || !field) continue;
      const row = this.tables.get(tableKey(ext, table))?.get(Number(idText));
      const finalValue = field === "$row" ? (row ? true : undefined) : row?.values[field];
      const ownWrite = lastOwn.get(key);
      if (!ownWrite || finalValue === ownWrite.value) continue;
      const noticeKey = `overwritten:${item.own.hash}:${item.by.hash}:${field}`;
      if (this.sentNotices.has(noticeKey)) continue;
      this.sentNotices.add(noticeKey);
      const existing = notices.find((notice) => notice.kind === "overwritten"
        && notice.commit.hash === item.own.hash && notice.by?.hash === item.by.hash
        && notice.channelId === item.channelId);
      if (existing) existing.fields.push(field === "$row" ? "row" : field);
      else notices.push({
        kind: "overwritten", commit: item.own, by: item.by,
        fields: [field === "$row" ? "row" : field], channelId: item.channelId,
      });
    }
    if (notices.length) this.noticeListeners.forEach((listener) => listener(notices));
  }

  // Two devices can draw the same row id (`newRowId`: the same millisecond and random part, once in 2048 for two
  // members writing at once), and the second insert of an id is refused on every member. So this device's commits
  // refused that way are written again: the same change, its rows under new ids (`movedId`), as a new commit. Others
  // see an ordinary commit. Bursts of posts from many members lost a message silently (mesh-test s3, s8).
  private redoClashes() {
    if (this.redoing || this.clashes.length === 0) return;
    this.redoing = true;
    try {
      for (const commit of this.clashes.splice(0)) {
        const reason = this.rejected.get(commit);
        if (reason && commit.ops.some((op) => op.kind === "insert" && reason === rowExists(op.id))) this.redo(commit);
      }
    } finally {
      this.redoing = false;
    }
  }

  private redo(commit: Commit) {
    const inserted = commit.ops.filter((op) => op.kind === "insert").map((op) => op.id);
    for (let attempt = 0; attempt < 8; attempt++) {
      const seed = `${commit.replica}:${commit.seq}:${attempt}`;
      const moved = new Map(inserted.map((id) => [id, movedId(id, seed)]));
      const replayed = replayCommit(commit);
      const ops = replayed.ops.map((op) => movedOp(op, moved));
      // Written again already (an earlier run of the app), whether that copy was taken or will be written again itself.
      const first = moved.get(inserted[0])!;
      if (this.commits.some((c) => c !== commit && c.replica === commit.replica && c.ops.some((op) => op.kind === "insert" && op.id === first))) return;
      if (ops.some((op) => op.kind === "insert" && this.has(op.ext, op.table, op.id))) continue;
      try {
        this.transact(replayed.action, () => ops.forEach((op) => this.write(op)));
        console.info(`[ledger] ${commit.action}: another member's change took a row id at the same moment; written again under new ids.`);
      } catch (e) {
        console.warn(`[ledger] ${commit.action}: not written again after a row id clash: ${(e as Error).message}`);
      }
      return;
    }
  }

  // Keeps the tables after the first `index` commits when that is a checkpoint place, and thins out old ones.
  private checkpoint(index: number, force = false) {
    if (index <= 0 || (!force && index % checkpointEvery !== 0)) return;
    if (this.checkpoints.some((c) => c.index === index)) {
      if (!force && index % persistCheckpointEvery === 0) this.scheduleCheckpointWrite();
      return;
    }
    this.checkpoints.push({ index, tables: copyTables(this.tables), genesis: this.genesis });
    this.checkpoints.sort((a, b) => a.index - b.index);
    this.thinCheckpoints(index);
    if (force || index % persistCheckpointEvery === 0) this.scheduleCheckpointWrite();
  }

  private thinCheckpoints(index: number): void {
    if (this.holds === 0)
      this.checkpoints = this.checkpoints.filter((c) => keepCheckpoint(c.index, index) || (c.index === this.slimEnd && c.index > 0));
  }

  private async restoreCheckpoint(checkpoint: StoredCheckpoint): Promise<boolean> {
    if (checkpoint.version !== 1 || !Number.isSafeInteger(checkpoint.index) || checkpoint.index <= 0
      || checkpoint.index > this.commits.length || typeof checkpoint.hash !== "string" || !checkpoint.hash
      || this.commits[checkpoint.index - 1]?.hash !== checkpoint.hash || !Array.isArray(checkpoint.tables)
      || !Array.isArray(checkpoint.rejected)) return false;
    const genesis = this.commits.find((commit) => commit.server === "");
    if (!genesis || checkpoint.genesisHash !== genesis.hash) return false;
    if (this.base ? checkpoint.base !== this.base.commit.hash || checkpoint.index < this.base.place : checkpoint.base) return false;
    const tables = new Map<string, Map<number, RowState>>([...this.tables.keys()].map((key) => [key, new Map()]));
    const seenTables = new Set<string>();
    const slices = createSlices();
    try {
      for (const entry of checkpoint.tables) {
        if (!Array.isArray(entry) || entry.length !== 2) return false;
        const [key, rows] = entry;
        if (isUnknownEmpty(tables, entry)) continue;
        const tableRows = tables.get(key);
        if (!tableRows || seenTables.has(key) || !Array.isArray(rows)) return false;
        seenTables.add(key);
        const [ext, tableName] = key.split("/");
        const manifest = this.manifests.get(ext)?.tables.find((table) => table.name === tableName);
        if (!manifest) return false;
        for (const row of rows) {
          if (!Array.isArray(row) || row.length !== 2) return false;
          const [id, state] = row;
          if (!Number.isSafeInteger(id) || id <= 0 || tableRows.has(id) || !state || typeof state !== "object"
            || !Number.isSafeInteger(state.creator) || !state.values || typeof state.values !== "object"
            || Array.isArray(state.values)) return false;
          const values = convertValues(tableName, manifest.columns, state.values as Values);
          if (Object.keys(values).length !== Object.keys(manifest.columns).length) return false;
          tableRows.set(id, { values: Object.fromEntries(Object.entries(values).map(([column, value]) => [column, toJson(value)])), creator: state.creator });
          if (slices.due()) await slices.rest();
        }
      }
      if (seenTables.size !== tables.size) return false;
      const prefix = this.commits.slice(0, checkpoint.index);
      const prefixHashes = new Set(prefix.map((commit) => commit.hash));
      const reasons = new Map<string, string>();
      for (const entry of checkpoint.rejected) {
        if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== "string" || typeof entry[1] !== "string"
          || !prefixHashes.has(entry[0]) || reasons.has(entry[0])) return false;
        reasons.set(entry[0], entry[1]);
      }
      this.tables = tables;
      this.genesis = genesis;
      this.applied = checkpoint.index;
      this.readyWaiters.splice(0).forEach((resolve) => resolve());
      this.rejected.clear();
      for (const commit of prefix) {
        const reason = reasons.get(commit.hash);
        if (reason) {
          this.rejected.set(commit, reason);
          if (commit.replica === this.signer.replica && commit.ops.some((op) => op.kind === "insert" && reason === rowExists(op.id)))
            this.clashes.push(commit);
        }
      }
      this.checkpoints = [{ index: checkpoint.index, tables: copyTables(tables), genesis }];
      return true;
    } catch {
      return false;
    }
  }

  // The newest checkpoint `storedBehind` commits back; undefined for a short history, which is stored whole.
  private checkpointToStore(): Checkpoint | undefined {
    if (this.applied < storedBehind + checkpointEvery) return undefined;
    return this.checkpoints.findLast((checkpoint) => checkpoint.index <= this.applied - storedBehind);
  }

  private scheduleCheckpointWrite(): void {
    if (!this.store.saveCheckpoint || this.cancelCheckpointWrite) return;
    const write = () => {
      this.cancelCheckpointWrite = null;
      void this.writeCheckpoint().catch((e) => console.warn("Workspace checkpoint not saved:", e));
    };
    const idle = globalThis as typeof globalThis & {
      requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (idle.requestIdleCallback) {
      const handle = idle.requestIdleCallback(write, { timeout: 30_000 });
      this.cancelCheckpointWrite = () => idle.cancelIdleCallback?.(handle);
    } else {
      const handle = setTimeout(write, 2_000);
      this.cancelCheckpointWrite = () => clearTimeout(handle);
    }
  }

  private writeCheckpoint(): Promise<void> {
    if (!this.store.saveCheckpoint) return Promise.resolve();
    this.checkpointWriting = this.checkpointWriting.catch(() => {}).then(async () => {
      await this.flush();
      // Late commits in the log that aren't applied yet moved the places the checkpoints were made at.
      if (this.dirty !== null) return this.scheduleCheckpointWrite();
      const checkpoint = this.checkpointToStore() ?? this.checkpoints.at(-1);
      if (!checkpoint || checkpoint.index > this.commits.length || checkpoint.index === this.persistedCheckpointIndex) return;
      const anchor = this.commits[checkpoint.index - 1];
      const genesis = checkpoint.genesis;
      if (!anchor?.hash || !genesis?.hash) return;
      const stored: StoredCheckpoint = {
        version: 1,
        index: checkpoint.index,
        hash: anchor.hash,
        genesisHash: genesis.hash,
        tables: [...checkpoint.tables].map(([key, rows]) => [key, [...rows].map(([id, row]) => [id, row])]),
        rejected: this.commits.slice(0, checkpoint.index)
          .flatMap((commit) => this.rejected.has(commit) ? [[commit.hash, this.rejected.get(commit)!] as [string, string]] : []),
        plugins: [...this.tables.get(tableKey("channels", "channels_plugins"))?.values() ?? []],
        ...(this.base ? { base: this.base.commit.hash } : {}),
        ...(this.refusedSnapshots.size ? { refused: [...this.refusedSnapshots] } : {}),
      };
      await this.store.saveCheckpoint!(this.workspaceId, stored);
      if (this.checkpoints.includes(checkpoint) && this.commits[checkpoint.index - 1]?.hash === stored.hash)
        this.persistedCheckpointIndex = checkpoint.index;
    });
    return this.checkpointWriting;
  }

  private clearStoredCheckpoint(): void {
    if (!this.store.deleteCheckpoint) return;
    this.checkpointWriting = this.checkpointWriting.catch(() => {}).then(async () => {
      await this.store.deleteCheckpoint!(this.workspaceId);
      this.persistedCheckpointIndex = null;
    });
    void this.checkpointWriting.catch((e) => console.warn("Stale workspace checkpoint not cleared:", e));
  }

  private applyCommit(commit: Commit, changed: Changes) {
    const applied = replayCommit(commit);
    if (commit.server === "") {
      if (this.genesis || applied.action !== genesisAction || applied.ops.length > 0) {
        this.rejected.set(commit, "Not this workspace's first commit.");
        return;
      }
      this.genesis = commit;
      this.readyWaiters.splice(0).forEach((resolve) => resolve());
      return;
    }
    if (!this.genesis) {
      this.rejected.set(commit, "Made before the workspace existed.");
      return;
    }
    if ((applied.action === "workspace.snapshot" || commit.snapshot) && !recordsSnapshot(applied)) {
      this.rejected.set(commit, "Snapshot metadata doesn't match its signed payload.");
      return;
    }
    const pending: Pending = { action: applied.action, time: commit.time, ops: [], undo: [], changed: new Map() };
    for (const op of applied.ops) {
      const reason = this.applyOp(op, commit.author, applied.action, pending, commit.as);
      if (reason) {
        this.undo(pending);
        this.rejected.set(commit, reason);
        if (commit.replica === this.signer.replica && reason === rowExists(op.id)) this.clashes.push(commit);
        return;
      }
    }
    for (const [key, ids] of pending.changed) for (const [id, change] of ids) track(changed, key, id, change);
  }

  // A state may be from before an app update: tables and columns added since are empty, as replaying its commits gives.
  private async decodeTables(entries: StoredCheckpoint["tables"]): Promise<Tables | null> {
    if (!Array.isArray(entries)) return null;
    const tables = new Map<string, Map<number, RowState>>([...this.tables.keys()].map((key) => [key, new Map()]));
    const seen = new Set<string>();
    const slices = createSlices();
    try {
      for (const entry of entries) {
        if (!Array.isArray(entry) || entry.length !== 2) return null;
        const [key, rows] = entry;
        if (isUnknownEmpty(tables, entry)) continue;
        const tableRows = tables.get(key);
        if (!tableRows || seen.has(key) || !Array.isArray(rows)) return null;
        seen.add(key);
        const [ext, tableName] = key.split("/");
        const manifest = this.manifests.get(ext)?.tables.find((table) => table.name === tableName);
        if (!manifest) return null;
        const columns = Object.keys(manifest.columns);
        for (const row of rows) {
          if (!Array.isArray(row) || row.length !== 2) return null;
          const [id, state] = row;
          if (!Number.isSafeInteger(id) || id <= 0 || tableRows.has(id) || !state || typeof state !== "object"
            || !Number.isSafeInteger(state.creator) || !state.values || typeof state.values !== "object"
            || Array.isArray(state.values)) return null;
          // A state cut before a plugin update but made after it has the update's columns, empty.
          const known = Object.entries(state.values as Values).filter(([column, value]) => value !== null || Object.hasOwn(manifest.columns, column));
          const values = convertValues(tableName, manifest.columns, Object.fromEntries(known));
          tableRows.set(id, { values: Object.fromEntries(columns.map((column) => [column, toJson(values[column] ?? null)])), creator: state.creator });
          if (slices.due()) await slices.rest();
        }
      }
      return tables;
    } catch {
      return null;
    }
  }

  private serializeTables(tables: Tables): StoredCheckpoint["tables"] {
    return [...tables].sort(([a], [b]) => a.localeCompare(b)).map(([key, rows]) => [
      key, [...rows].sort(([a], [b]) => a - b).map(([id, row]) => [id, row]),
    ]);
  }

  // Applies one change if the author may make it; returns why not otherwise.
  private applyOp(op: Op, author: string, action: string, pending: Pending, as?: number): string | null {
    const manifest = this.manifests.get(op.ext);
    const table = manifest?.tables.find((t) => t.name === op.table);
    if (!manifest || !table) return `Unknown table ${op.ext}/${op.table}.`;
    const key = tableKey(op.ext, op.table);
    const rows = this.tables.get(key)!;
    const existing = rows.get(op.id);
    let values: Record<string, ApiValue> | null = null;
    if (op.kind !== "delete") {
      let result = checked.get(op);
      if (!result) {
        try {
          const converted = convertValues(op.table, table.columns, op.values ?? {});
          result = { values: Object.fromEntries(Object.entries(converted).map(([k, v]) => [k, toJson(v)])) };
        } catch (e) {
          result = { error: (e as Error).message };
        }
        checked.set(op, result);
      }
      if ("error" in result) return result.error;
      values = result.values;
    }
    if (op.kind === "insert" && existing) return rowExists(op.id);
    // Changes to a row someone else deleted meanwhile do nothing.
    if (op.kind !== "insert" && !existing) return null;

    let after: RowState | undefined;
    if (op.kind === "insert") {
      const full: Record<string, ApiValue> = {};
      for (const column of Object.keys(table.columns)) full[column] = values![column] ?? null;
      after = { values: full, creator: as ?? userNumberOf(author) };
    } else if (op.kind === "update") {
      after = { values: { ...existing!.values, ...values }, creator: existing!.creator };
    }
    // A host's commit marked `as` is judged as its bot: the bot must be enabled and hosted by the signer.
    let actor = userNumberOf(author);
    if (as !== undefined) {
      const bot = this.select("bots", "bots_bots", { user_id: as })[0];
      if (!bot || bot.host !== actor || bot.enabled !== true || bot.status !== "enabled") return "Not a bot this member hosts.";
      actor = as;
    }
    const judge = (by: number) => this.policy({
      author: by, owner: userNumberOf(this.genesis!.author), action, op,
      before: existing ? { id: op.id, ...existing.values } as JsonRow : null,
      after: after ? { id: op.id, ...after.values } as JsonRow : null,
      time: pending.time,
      rows: (ext, t, where = {}) => this.select(ext, t, where),
      creator: (ext, t, id) => this.tables.get(tableKey(ext, t))?.get(id)?.creator ?? null,
    });
    const reason = judge(actor);
    if (reason) return reason;
    if (as !== undefined && pending.for !== undefined && op.ext !== botsOwnPlugin) {
      const asker = judge(pending.for);
      if (asker) return `Not for the member who asked: ${asker}`;
    }

    pending.undo.push({ key, id: op.id, previous: existing });
    if (after) rows.set(op.id, after);
    else rows.delete(op.id);
    track(pending.changed, key, op.id, op.kind);
    return null;
  }

  private undo(pending: Pending) {
    for (const { key, id, previous } of pending.undo.toReversed()) {
      const rows = this.tables.get(key)!;
      if (previous) rows.set(id, previous);
      else rows.delete(id);
    }
  }

  private rollback() {
    const pending = this.pending!;
    this.pending = null;
    this.undo(pending);
  }

  private finish() {
    const pending = this.pending!;
    this.pending = null;
    if (pending.ops.length === 0) return;
    const unsigned: UnsignedCommit = {
      server: this.workspaceId, author: this.signer.author, key: this.signer.key, replica: this.signer.replica,
      seq: this.seq++, clock: ++this.clock, time: pending.time, action: pending.action, ops: pending.ops,
      ...(pending.as ? { as: pending.as } : {}),
      ...(pending.snapshot ? { snapshot: pending.snapshot.ref } : {}),
    };
    // In the log right away (already applied); the hash arrives once it is signed.
    const commit: Commit = { ...unsigned, sig: "", hash: "" };
    this.commits.push(commit);
    this.unsaved++;
    this.applied = this.commits.length;
    this.checkpoint(this.applied);
    this.slimOld();
    this.emit(pending.changed);
    this.signing = this.signing.then(async () => {
      const signed = await signCommit(unsigned, this.signer.privateKey);
      commit.sig = signed.sig;
      commit.hash = signed.hash;
      this.hashes.add(commit.hash);
      this.sigs.add(commit.sig);
      if (pending.snapshot && commit.action === "workspace.snapshot") {
        this.snapshotStates.set(commit.hash, pending.snapshot.state);
        this.ownSnapshots.add(commit.hash);
      }
      await this.store.add(this.workspaceId, [commit]);
      this.unsaved--;
      this.slimOld();
      this.sent.forEach((listener) => listener([commit]));
    }).catch((e) => console.error("Commit not saved:", e));
  }

  private emit(changed: Changes | ServerEvent[]) {
    const events = Array.isArray(changed) ? changed : [...changed].flatMap(([key, ids]) => {
      const [plugin, table] = key.split("/");
      return (["insert", "update", "delete"] as const).map((change) => ({
        plugin, table, change, ids: [...ids].filter(([, c]) => c === change).map(([id]) => id),
      })).filter((e) => e.ids.length > 0);
    });
    for (const event of events) this.listeners.forEach((listener) => listener(event));
  }
}

// A received commit's signature, before it is checked; null if there is none (verifyCommit drops it then).
function sigOf(raw: unknown): string | null {
  const sig = raw && typeof raw === "object" ? (raw as { sig?: unknown }).sig : undefined;
  return typeof sig === "string" && sig !== "" ? sig : null;
}

// Whether a snapshot commit is only the record of the snapshot it is signed with.
function recordsSnapshot(commit: Commit): boolean {
  const ref = commit.snapshot;
  const [op, ...others] = commit.ops;
  const row = op?.values;
  return commit.action === "workspace.snapshot" && !!ref && others.length === 0 && op?.ext === "members" && op.table === "members_snapshots"
    && op.kind === "insert" && row?.cutoff_index === ref.index && row.cutoff_hash === ref.hash && row.genesis_hash === ref.genesisHash
    && row.content === ref.content && row.vector === JSON.stringify(ref.vector) && row.archive_content === (ref.archiveContent ?? null)
    && row.created_by === userNumberOf(commit.author);
}

async function sameTables(a: Tables, b: Tables): Promise<boolean> {
  const slices = createSlices();
  for (const key of new Set([...a.keys(), ...b.keys()])) {
    const [x, y] = [a.get(key), b.get(key)];
    if ((x?.size ?? 0) !== (y?.size ?? 0)) return false;
    for (const [id, row] of x ?? []) {
      const other = y!.get(id);
      if (!other || other.creator !== row.creator || !sameValues(row.values, other.values)) return false;
      if (slices.due()) await slices.rest();
    }
  }
  return true;
}

// Several changes to one row in a batch add up: inserted then updated is an insert, inserted then deleted is nothing.
function track(changes: Changes, key: string, id: number, change: Change) {
  const rows = changes.get(key) ?? changes.set(key, new Map()).get(key)!;
  const previous = rows.get(id);
  if (previous === "insert" && change === "delete") rows.delete(id);
  else if (previous === "insert" || (previous === "delete" && change === "insert")) rows.set(id, previous === "insert" ? "insert" : "update");
  else rows.set(id, change);
}

function diff(before: Tables, after: Tables): ServerEvent[] {
  const events: ServerEvent[] = [];
  for (const [key, rows] of after) {
    const old = before.get(key) ?? new Map<number, RowState>();
    const [plugin, table] = key.split("/");
    const inserted: number[] = [];
    const updated: number[] = [];
    const deleted: number[] = [];
    for (const [id, row] of rows) {
      const previous = old.get(id);
      if (!previous) inserted.push(id);
      else if (!sameValues(previous.values, row.values)) updated.push(id);
    }
    for (const id of old.keys()) if (!rows.has(id)) deleted.push(id);
    if (inserted.length > 0) events.push({ plugin, table, change: "insert", ids: inserted });
    if (updated.length > 0) events.push({ plugin, table, change: "update", ids: updated });
    if (deleted.length > 0) events.push({ plugin, table, change: "delete", ids: deleted });
  }
  return events;
}

// `diff` limited to the rows in `touched` (table key -> row ids).
function diffRows(before: Tables, after: Tables, touched: Map<string, Set<number>>): ServerEvent[] {
  const events: ServerEvent[] = [];
  for (const [key, ids] of touched) {
    const old = before.get(key);
    const rows = after.get(key);
    const [plugin, table] = key.split("/");
    const inserted: number[] = [];
    const updated: number[] = [];
    const deleted: number[] = [];
    for (const id of ids) {
      const previous = old?.get(id);
      const row = rows?.get(id);
      if (row && !previous) inserted.push(id);
      else if (row && previous && !sameValues(previous.values, row.values)) updated.push(id);
      else if (!row && previous) deleted.push(id);
    }
    if (inserted.length > 0) events.push({ plugin, table, change: "insert", ids: inserted });
    if (updated.length > 0) events.push({ plugin, table, change: "update", ids: updated });
    if (deleted.length > 0) events.push({ plugin, table, change: "delete", ids: deleted });
  }
  return events;
}

function sameValues(a: Record<string, ApiValue>, b: Record<string, ApiValue>) {
  const keys = Object.keys(b);
  return keys.length === Object.keys(a).length && keys.every((k) => a[k] === b[k]);
}

// One plugin's view of the ledger, with the same interface as its in-memory tables.
class LedgerTables implements PluginStore {
  constructor(private readonly ledger: Ledger, private readonly manifest: MockManifest) {}

  insert(table: string, values: Values, after = 0): number {
    const t = this.own(table);
    const converted = convertValues(t.name, t.columns, values);
    let id = rowIdAfter(after);
    // Another member's row may hold the id this device drew (both drew it in the same millisecond): draw again.
    while (this.ledger.has(this.manifest.name, t.name, id)) id = rowIdAfter(after);
    const full: Record<string, ApiValue> = {};
    for (const column of Object.keys(t.columns)) full[column] = toJson(converted[column] ?? null);
    this.ledger.write({ ext: this.manifest.name, table: t.name, kind: "insert", id, values: full });
    return id;
  }

  select(table: string, where: Values = {}): JsonRow[] {
    const t = this.own(table);
    return this.ledger.select(this.manifest.name, t.name, this.conditions(t, where));
  }

  selectAmong(table: string, column: string, values: ReadonlySet<ApiValue>): JsonRow[] {
    const t = this.own(table);
    requireColumn(t.name, t.columns, column);
    return this.ledger.selectAmong(this.manifest.name, t.name, column, values);
  }

  update(table: string, values: Values, where: Values): number {
    const t = this.own(table);
    requireWhere(where);
    const changes = Object.fromEntries(Object.entries(convertValues(t.name, t.columns, values)).map(([k, v]) => [k, toJson(v)]));
    const rows = this.ledger.select(this.manifest.name, t.name, this.conditions(t, where));
    this.ledger.transact(`${this.manifest.name}.update`, () => {
      for (const row of rows) {
        const changed = Object.fromEntries(Object.entries(changes).filter(([k, v]) => row[k] !== v));
        if (Object.keys(changed).length > 0)
          this.ledger.write({ ext: this.manifest.name, table: t.name, kind: "update", id: row.id, values: changed });
      }
    });
    return rows.length;
  }

  delete(table: string, where: Values): number {
    const t = this.own(table);
    requireWhere(where);
    const rows = this.ledger.select(this.manifest.name, t.name, this.conditions(t, where));
    this.ledger.transact(`${this.manifest.name}.delete`, () => {
      for (const row of rows) this.ledger.write({ ext: this.manifest.name, table: t.name, kind: "delete", id: row.id });
    });
    return rows.length;
  }

  private conditions(t: MockManifest["tables"][number], where: Values): Record<string, ApiValue> {
    const converted = convertValues(t.name, { id: "bigint", ...t.columns }, where);
    return Object.fromEntries(Object.entries(converted).map(([k, v]) => [k, toJson(v)]));
  }

  private own(table: string) {
    const name = identifier(table);
    const t = this.manifest.tables.find((x) => x.name === name);
    if (!t) throw notOwned(this.manifest, name);
    return t;
  }
}

// A backend whose plugins keep their tables in the ledger, acting as its signer. Plugins named in `local`
// keep theirs in memory on this device instead (short-lived state like voice presence).
export function createLedgerBackend(ledger: Ledger, local: string[] = [], services: Services = {}): MockBackend {
  return new MockBackend({
    userId: ledger.me,
    services,
    store: (manifest, emit) => {
      if (local.includes(manifest.name)) return new MockPluginData(manifest, emit);
      ledger.subscribe((event) => event.plugin === manifest.name && emit(event));
      return ledger.register(manifest);
    },
    transact: (run, action, as, forMember) => (as ? ledger.transactAs(as, action, run, forMember) : ledger.transact(action, run)),
  });
}
