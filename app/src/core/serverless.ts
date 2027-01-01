// The serverless workspaces this account is in, connected to the rest of the app like any other workspace. Their invite
// codes are also kept in the account's vault on the user server (core/vault.ts), so the account's other computers
// join them too; only the codes, the data comes from the members as usual.
import { countMessagesSince, findMissed, watchMessages } from "../plugins/builtin/chat/mentions";
import { createEffect, createRoot, createSignal, untrack } from "solid-js";
import type { HistoryNotice, Ledger } from "../p2p/ledger";
import type { SyncProgress } from "../p2p/sync";
import { userNumberOf } from "../p2p/log";
import { publicKeysOf } from "../p2p/memberKeys";
import {
  adoptNewerSecret, createWorkspace, importWorkspace, joinLocalWorkspace, joinWorkspace, joinWorkspaceEntry, joinedWorkspaces, leaveWorkspace, moveWorkspace, openLocalWorkspace, openWorkspace, postMemberNote, type ExistingFolder,
  type Folder, type OpenWorkspace, type Removal, type WorkspaceEntry,
} from "../p2p/workspaces";
import { inviteCode } from "../p2p/invite";
import { pairRoom, pairWithNode, parseNodeCode } from "../p2p/pair";
import { pagePathRule, validPagePath } from "../system/nodes";
import { currentTurn, loadTurn } from "../p2p/ice";
import { joinRoom } from "trystero";
import { call, leaveVoice, watchVoice } from "../voice/state";
import { account, accountAgreementKey, accountKey, accountPublished, accountSync } from "./account";
import { readVaultDoc, updateVault } from "./vault";
import { claimedExplore, keptHere, leftHere, listedEntry, mergedList, withEntry, type SavedServer, type SavedServers } from "./workspaceList";
import { desktop } from "./desktop";
import { devBuild } from "./devBuild";
import { loadMembers, member } from "./members";
import { forgetCustomEmoji } from "./customEmoji";
import { notify } from "./notifier";
import { showNotice } from "./notices";
import { forgetNodes, loadNodes } from "./nodes";
import { isPopout } from "./popout";
import { forgetRoles, loadRoles } from "./roles";
import { closeTabs, current, openWorkspace as showServer, tabLocation, tabs } from "./navigation";
import { addWorkspace, channelLabel, failWorkspace, knownWorkspaceName, rememberWorkspaceName, removeWorkspace, showRemembered, workspaces, sleepWorkspace, suspendWorkspace } from "./workspaces";
import { lowMemory } from "./lowMemory";
import { noteOpened, noteSeen, workspaceCheckInterval } from "./workspacePriority";
import { runsBots } from "./bots";
import { sharedSources } from "./ai/sharing";
import { applyWorkspaceCommitAgain } from "./workspaceHistoryActions";
import { showOverlay, workspacePage } from "./ui";

const open = new Map<string, OpenWorkspace>();
const historyNoticeStops = new Map<string, () => void>();
const listVault = "servers";

const [version, setVersion] = createSignal(0);

function me() {
  const signedIn = account();
  if (!signedIn) throw new Error("Not signed in.");
  return signedIn;
}

export function attach(server: OpenWorkspace) {
  const id = server.entry.id;
  historyNoticeStops.get(id)?.();
  historyNoticeStops.set(id, server.ledger.subscribeNotices((notices) => {
    if (server.sync.progress().kind === "current") return showHistoryNotices(id, notices);
    // Changes refused long ago come by again while catching up; the device that made them was told then.
    const here = notices.filter((notice) => server.ledger.madeHere(notice.commit));
    if (here.length) void afterCatchUp(server.sync).then(() => {
      const still = here.filter((notice) => notice.kind !== "rejected" || server.ledger.refusal(notice.commit) !== null);
      if (open.get(id) === server && still.length) showHistoryNotices(id, still);
    });
  }));
  open.set(id, server);
  awakeUntil.set(id, Date.now() + catchUpMs);
  noteSeen(id);
  setVersion((v) => v + 1);
  server.onRemoved((why) => void removedFrom(id, why).catch((e) => console.warn(`Leaving ${id} after the removal failed:`, e)));
  server.onSecretChange(() => recordSecret(server.entry));
  addWorkspace(id, server.api);
  const people = Promise.allSettled([loadMembers(id, server.api), loadRoles(id, server.api, () => server.ledger.owner)]);
  void loadNodes(id, server.api);
  // Calls and mention pings belong to the main window; a view window only needs the data it shows.
  if (!isPopout()) {
    void watchVoice(id, server.api);
    watchMessages(id, server.api, () => afterCatchUp(server.sync));
    void people.then(() => findMissed(id, server.api)).catch((e) => console.warn(`Finding unread messages in ${id} failed:`, e));
  }
}

// Resolves once the workspace isn't catching up, or its catch-up got stuck.
const stuckMs = 30_000;
export async function afterCatchUp(sync: Pick<OpenWorkspace["sync"], "progress">): Promise<void> {
  let least = Infinity;
  let since = Date.now();
  for (let now = sync.progress(); now.kind === "behind"; now = sync.progress()) {
    if (now.missing < least) [least, since] = [now.missing, Date.now()];
    else if (Date.now() - since > stuckMs) return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

const maxNoticeLines = 8;
// The same line many times (a hundred changes refused for one reason) is one line with a count.
function grouped(lines: string[]): string[] {
  const counts = new Map<string, number>();
  for (const line of lines) counts.set(line, (counts.get(line) ?? 0) + 1);
  const result = [...counts].map(([line, count]) => (count > 1 ? `${line} (${count} times)` : line));
  return result.length > maxNoticeLines ? [...result.slice(0, maxNoticeLines), `and ${result.length - maxNoticeLines} more`] : result;
}

// Data from a newer version (a table this one doesn't know): not the member's mistake, so one plain explanation.
const newerData = /^Unknown (table|plugin)/;
// Another device made the same plugin update or registration first: what this one wanted is done, so nothing to say.
const doneElsewhere = /^(A plugin update must use a newer version|That plugin (or channel type )?is already in this workspace)/;

function showHistoryNotices(id: string, notices: HistoryNotice[]): void {
  const unknown = notices.filter((notice) => notice.kind === "rejected" && newerData.test(notice.reason ?? ""));
  const rejected = notices.filter((notice) => notice.kind === "rejected" && !unknown.includes(notice) && !doneElsewhere.test(notice.reason ?? ""));
  const name = workspaces.byId[id]?.info.name ?? "workspace";
  if (unknown.length) {
    const tables = [...new Set(unknown.map((notice) => /Unknown \w+ ([^.]+)/.exec(notice.reason ?? "")?.[1] ?? ""))].filter(Boolean);
    showNotice(
      "Another MakeWork is newer than this one",
      `${unknown.length === 1 ? "A change" : `${unknown.length} changes`} in ${name} use data this version doesn't know${tables.length ? ` (${tables.slice(0, 3).join(", ")}${tables.length > 3 ? ", ..." : ""})` : ""}. `
        + "A member or another copy of this app on your account runs a newer version. Update this app to read them.",
    );
  }
  if (!rejected.length) return;
  const channelName = (channelId: number) => {
    const channel = workspaces.byId[id]?.allChannels.find((item) => item.id === channelId);
    return channel ? channelLabel(id, channel) : `channel ${channelId}`;
  };
  const parts = grouped([
    ...rejected.map((notice) => `${notice.reason ?? "One of your changes was refused"} in ${notice.channelId === null ? name : channelName(notice.channelId)}`),
  ]);
  showNotice(
    "Some of your changes weren't applied",
    parts.join(". ") + ".",
    [
      { label: "Show in history", run: () => showOverlay(workspacePage(id, "history")) },
      {
        label: "Apply again",
        run: () => void (async () => {
          for (const notice of rejected) {
            const ledger = open.get(id)?.ledger;
            if (!ledger) {
              showNotice("Change not applied again", "This workspace is no longer open.");
              break;
            }
            try {
              await applyWorkspaceCommitAgain(ledger, notice.commit.hash);
            } catch (error) {
              showNotice("Change not applied again", error instanceof Error ? error.message : String(error));
            }
          }
        })(),
      },
    ],
  );
}

function stopHistoryNotices(id: string): void {
  historyNoticeStops.get(id)?.();
  historyNoticeStops.delete(id);
}

// The joined workspaces not opened yet since the start.
const waiting = new Set<string>();

// Lists the joined workspaces at once, as they were last seen here, before any is open.
export async function listServerless(): Promise<string[]> {
  const entries = await joinedWorkspaces(me());
  for (const { id } of entries) {
    waiting.add(id);
    showRemembered(id, userNumberOf(me().id));
  }
  return entries.map(({ id }) => id);
}

async function openWaiting(id: string): Promise<void> {
  if (!waiting.delete(id)) return;
  try {
    // Read again: the account's list may have brought a newer secret meanwhile.
    const entry = (await joinedWorkspaces(me())).find((item) => item.id === id);
    if (!entry || open.has(id)) return;
    const offline = me().offlineMode;
    const server = await openWorkspace(entry, me());
    attach(server);
    if (me().offlineMode === offline) return;
    await closeForReopen(id, server);
    await reopen(id, server.entry);
  } catch (e) {
    console.warn(`Server ${id} not opened:`, e);
    failWorkspace(id, e);
  }
}

// A workspace that takes longer (a slow drive) goes on opening beside the next one.
const patienceMs = 8000;
const openPatiently = (id: string) =>
  Promise.race([openWaiting(id), new Promise<void>((resolve) => setTimeout(resolve, patienceMs))]);

// With low memory, the next one opens once this one caught up and closed, or after a while so bots don't wait long.
const betweenMs = 30_000;
async function closedOrWaited(id: string): Promise<void> {
  const until = Date.now() + betweenMs;
  while (open.has(id) && !inUse(id) && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 1000));
}

// Opens the listed workspaces: resolves once the shown one is open, the others follow one at a time. One the member
// goes to meanwhile opens right away.
export async function openServerless(): Promise<void> {
  const next = () => {
    const shown = current()?.workspaceId;
    return shown && waiting.has(shown) ? shown : workspaces.order.find((id) => waiting.has(id)) ?? waiting.values().next().value;
  };
  const first = next();
  const firstOpen = first ? openPatiently(first) : undefined;
  createRoot(() => createEffect(() => {
    const id = current()?.workspaceId;
    if (id) void openWaiting(id);
  }));
  await firstOpen;
  const rest = (async () => {
    for (let id = next(); id; id = next()) {
      await openPatiently(id);
      if (lowMemory()) await closedOrWaited(id);
    }
  })();
  setListLoading(true);
  listSynced = rest.then(syncServerList);
  void listSynced.finally(() => setListLoading(false));
  watchServerList();
  openAddedWorkspaces();
  if (!isPopout()) keepMemoryLow();
}

// Low memory (core/lowMemory.ts): a workspace stays open for `leftMs` after it was last on screen, the `keptOpen` last
// ones at most, and while this device is in its call, runs its bots or shares an AI Node with it. The others are closed, and opened again one at a
// time to catch up, each as often as its priority says (core/workspacePriority.ts), which lights up channels with
// messages that came meanwhile; showing one opens it at once. A closed workspace keeps its place, name and channels;
// its members see this device as offline.
const leftMs = 15 * 60_000;
const keptOpen = 3;
// A check ends once the workspace caught up with a member and nothing new came for `quietMs`, or after `catchUpMs`.
const catchUpMs = 2 * 60_000;
const quietMs = 20_000;
const tickMs = 10_000;
const awakeUntil = new Map<string, number>();
// When each was last on screen, in its call, running its bots or sharing an AI Node.
const usedAt = new Map<string, number>();
// `spread` varies the time to the next check, so workspaces closed together don't stay in step.
interface Sleeping { entry: WorkspaceEntry; since: number; spread: number; retryAt?: number }
const asleep = new Map<string, Sleeping>();
// The one being checked, and how much of its history was here when it last grew.
let checking: string | null = null;
let checkOpening = false;
const quiet = new Map<string, { commits: number; since: number }>();
let keepingMemoryLow = false;

export function isAsleep(id: string): boolean {
  version();
  return asleep.has(id);
}

const inUse = (id: string) => current()?.workspaceId === id || call()?.workspaceId === id || runsBots(id) || sharedSources(id).length > 0;

function caughtUp(id: string, server: OpenWorkspace, now: number): boolean {
  const commits = server.ledger.commitCount;
  const before = quiet.get(id);
  if (!server.sync.isCaughtUp() || server.sync.peersWithData() === 0 || before?.commits !== commits) {
    quiet.set(id, { commits, since: now });
    return false;
  }
  return now - before.since >= quietMs;
}

// The one most behind for how often it is checked.
function nextCheck(now: number): string | undefined {
  let found: { id: string; late: number } | undefined;
  for (const [id, { since, spread, retryAt }] of asleep) {
    const every = workspaceCheckInterval(id) * spread;
    const late = (now - Math.max(since + every, retryAt ?? 0)) / every;
    if (late >= 0 && (!found || late > found.late)) found = { id, late };
  }
  return found?.id;
}

function tickLowMemory(): void {
  const now = Date.now();
  const shown = current()?.workspaceId;
  if (shown && workspaces.byId[shown] && document.hasFocus()) noteOpened(shown);
  if (!lowMemory()) {
    const [id] = asleep.keys();
    if (id) void wake(id);
    return;
  }
  for (const id of open.keys()) if (inUse(id)) usedAt.set(id, now);
  const recent = [...open.keys()]
    .filter((id) => !inUse(id) && now - (usedAt.get(id) ?? 0) < leftMs)
    .toSorted((a, b) => usedAt.get(b)! - usedAt.get(a)!)
    .slice(0, keptOpen);
  for (const [id, server] of [...open]) {
    if (inUse(id) || recent.includes(id)) {
      if (checking === id) checking = null;
    } else if (caughtUp(id, server, now) || now >= (awakeUntil.get(id) ?? 0)) void putToSleep(id);
  }
  // Left, or failed to open again, meanwhile.
  if (checking !== null && !checkOpening && !open.has(checking)) checking = null;
  if (checking !== null) return;
  const due = nextCheck(now);
  if (!due) return;
  checking = due;
  checkOpening = true;
  void wake(due).finally(() => (checkOpening = false));
}

function keepMemoryLow(): void {
  if (keepingMemoryLow) return;
  keepingMemoryLow = true;
  setInterval(tickLowMemory, tickMs);
  createRoot(() => createEffect(() => {
    const id = current()?.workspaceId;
    if (!id) return;
    untrack(() => workspaces.byId[id] && noteOpened(id));
    usedAt.set(id, Date.now());
    if (asleep.has(id)) void wake(id);
  }));
}

async function putToSleep(id: string): Promise<void> {
  const server = open.get(id);
  if (!server) return;
  asleep.set(id, { entry: server.entry, since: Date.now(), spread: 0.85 + Math.random() * 0.3 });
  awakeUntil.delete(id);
  quiet.delete(id);
  if (checking === id) checking = null;
  stopHistoryNotices(id);
  open.delete(id);
  sleepWorkspace(id);
  setVersion((v) => v + 1);
  await server.close().catch((e) => console.warn(`Workspace ${id} didn't close cleanly:`, e));
}

async function wake(id: string): Promise<void> {
  const sleeping = asleep.get(id);
  if (!sleeping) return;
  asleep.delete(id);
  countMessagesSince(id, sleeping.since);
  if (await reopen(id, sleeping.entry)) return;
  asleep.set(id, { ...sleeping, retryAt: Date.now() + 60_000 });
  if (checking === id) checking = null;
}

let listSynced: Promise<SavedServer[] | null> = Promise.resolve(null);
// The account's list is being read for the first time since the start: there may be workspaces to come.
const [listLoading, setListLoading] = createSignal(false);
export { listLoading };

const listRefreshMs = 5 * 60_000;
const listFocusMs = 30_000;
let watchingList = false;
let listReadAt = 0;

// Workspaces joined or left on the account's other devices show up here while the app is open too.
function watchServerList(): void {
  if (watchingList) return;
  watchingList = true;
  const refresh = (afterMs: number) => {
    if (account() && Date.now() - listReadAt >= afterMs) void syncServerList();
  };
  setInterval(() => refresh(listRefreshMs), 60_000);
  window.addEventListener("focus", () => refresh(listFocusMs));
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) refresh(listFocusMs);
    // A phone may kill the app in the background; without a checkpoint its next start replays the whole history.
    else if (!desktop) for (const { ledger } of open.values())
      void ledger.saveCheckpointIfBehind().catch((e) => console.warn("Workspace checkpoint not saved:", e));
  });
}

// Whether to create Explore MakeWork now: only for an account that never had a workspace on any device. Claimed in the
// account's list, so two devices can't both, and not at all while that list can't be read.
export async function claimExplore(): Promise<boolean> {
  if (open.size > 0 || (await joinedWorkspaces(me())).length > 0) return false;
  if (me().offline) return true;
  const listed = await listSynced;
  if (!listed || listed.length > 0 || open.size > 0) return false;
  let claimed = false;
  await updateVault<SavedServers>(listVault, (current) => {
    const next = claimedExplore(current);
    claimed = next !== null;
    return next;
  });
  return claimed;
}

// Opens one workspace on its own, for a view window. False when this computer hasn't joined it (the view window
// then shows the workspace as not connected).
export async function startWorkspace(id: string): Promise<boolean> {
  const entry = (await joinedWorkspaces(me())).find((server) => server.id === id);
  if (!entry) return false;
  try {
    attach(await openWorkspace(entry, me()));
    return true;
  } catch (error) {
    console.warn(`Server ${id} not opened:`, error);
    return false;
  }
}

// A workspace only this device has (p2p/workspaces.ts). Resolves with its id.
export async function startLocalWorkspace(key: string, name: string): Promise<string> {
  const server = await openLocalWorkspace(me(), key, name);
  attach(server);
  return server.entry.id;
}

// Tells the main window about a workspace another window of the app added.
const windowsChannel = "mw.workspaces";
export async function keepLocalWorkspace(key: string, id: string): Promise<void> {
  const server = open.get(id);
  if (!server?.entry.local) throw new Error("That workspace isn't open.");
  const entry = await joinLocalWorkspace(me(), key, server.entry);
  rememberWorkspaceName(id, workspaces.byId[id]?.info.name ?? "");
  await closeForReopen(id, server);
  if (!(await reopen(id, entry))) throw new Error("The workspace was kept, but didn't open again. Close this window and open it again.");
  listWorkspace(entry);
  const windows = new BroadcastChannel(windowsChannel);
  windows.postMessage(id);
  windows.close();
}
// Shows the workspaces another window of the app joined since this one started, without opening them.
export async function listJoinedElsewhere(): Promise<void> {
  for (const { id } of await joinedWorkspaces(me())) if (!workspaces.byId[id]) showRemembered(id, userNumberOf(me().id));
}
function openAddedWorkspaces(): void {
  if (typeof BroadcastChannel === "undefined") return;
  new BroadcastChannel(windowsChannel).onmessage = ({ data }) => {
    if (typeof data === "string" && !open.has(data)) void startWorkspace(data);
  };
}

// Turns sync on for the open workspaces after the offline account was registered: its id doesn't change, so the app
// doesn't reopen them on its own. Each is closed and opened again, now with the network.
export async function resumeSync(): Promise<void> {
  if (me().offline) return;
  await refreshWorkspaceConnections();
}

export async function refreshWorkspaceConnections(): Promise<void> {
  if (call()) await leaveVoice();
  for (const id of [...open.keys()]) {
    const server = open.get(id);
    if (!server) continue;
    await closeForReopen(id, server);
    await reopen(id, server.entry);
  }
  if (!me().offline && !me().offlineMode) void syncServerList();
}

// Closes an open workspace so it can be opened again (new secret, the network back, a moved folder). A close that
// fails is only logged: the workspace is out of `open` either way, and the caller goes on to open it again.
async function closeForReopen(id: string, server: OpenWorkspace): Promise<void> {
  suspendWorkspace(id);
  stopHistoryNotices(id);
  open.delete(id);
  setVersion((v) => v + 1);
  await server.close().catch((e) => console.warn(`Workspace ${id} didn't close cleanly:`, e));
}

// This app is going (core/farewell.ts): every open workspace's members hear it at once (p2p/mesh.ts `bye`).
export function sayGoodbyeEverywhere(): Promise<void> {
  return Promise.allSettled([...open.values()].map((workspace) => workspace.sync.mesh?.bye())).then(() => {});
}

// The app quits (core/farewell.ts): every workspace closes cleanly, leaving its rooms and saving its checkpoint.
export async function closeAllWorkspaces(): Promise<void> {
  waiting.clear();
  await Promise.allSettled([...open].map(([id, workspace]) => closeForReopen(id, workspace)));
}

// Opens a workspace again after closeForReopen. A failure is logged and told, and never stops the caller's loop over
// the other workspaces.
async function reopen(id: string, entry: WorkspaceEntry): Promise<boolean> {
  try {
    attach(await openWorkspace(entry, me()));
    return true;
  } catch (e) {
    console.warn(`Workspace ${id} not opened again:`, e);
    return false;
  }
}

// Joins the workspaces this account joined on its other devices, adds the ones joined only here to its list, and
// follows the ones left elsewhere. Resolves with the list, or null when it couldn't be read. One run at a time.
let syncingList: Promise<SavedServer[] | null> | null = null;
function syncServerList(): Promise<SavedServer[] | null> {
  return (syncingList ??= readServerList().catch((e: unknown) => {
    console.warn("The account's server list wasn't synced:", e);
    return null;
  }).finally(() => (syncingList = null)));
}

async function readServerList(): Promise<SavedServer[] | null> {
  const signedIn = me();
  // An offline account isn't on the user server, so its workspaces stay only on this device.
  if (signedIn.offline || signedIn.offlineMode) return null;
  listReadAt = Date.now();
  await accountPublished();
  if (accountSync().state !== "ok") return null;
  const here = await joinedWorkspaces(signedIn);
  const left = leftHere.ids(signedIn.id);
  const saved = devBuild
    ? await readVaultDoc<SavedServers>(listVault)
    : await updateVault<SavedServers>(listVault, (current) => mergedList(current, here, left, knownWorkspaceName));
  // Null also without access to the vault (no agreement key), when nobody can tell what is in it.
  if (!saved) return accountAgreementKey() ? [] : null;
  // In the list now, so joining again on another device counts here too. Only cleared here, where nothing joins from
  // an older copy of the list meanwhile. A dev build's leaves are never in the list.
  if (!devBuild) for (const id of left) leftHere.remove(signedIn.id, id);
  const isSignedIn = () => account()?.id === signedIn.id;
  for (const s of saved.servers) {
    if (!isSignedIn()) return null;
    if (s.left) {
      followLeave(s.id);
      continue;
    }
    if (s.name) rememberWorkspaceName(s.id, s.name);
    if (await adoptNewerSecret(signedIn, s.id, s)) await reopenWithNewSecret(s.id);
  }
  // Together, so one that opens slowly doesn't hold back the others.
  await Promise.all(saved.servers.map(async (s) => {
    const unwanted = () => !isSignedIn() || open.has(s.id) || leftHere.ids(signedIn.id).has(s.id);
    if (s.left || !s.secret || unwanted() || (await joinedWorkspaces(signedIn)).some((e) => e.id === s.id) || unwanted()) return;
    try {
      attach(await joinWorkspaceEntry(signedIn, {
        id: s.id, secret: s.secret, v: 3, generation: s.generation, recoverySecrets: s.recoverySecrets,
      }));
      if (!current()) showServer(s.id);
    } catch (e) {
      console.warn(`Server ${s.id} from the account's list not joined:`, e);
    }
  }));
  return saved.servers;
}

// Opened again with the list's secret, so it joins the room the other members are in.
async function reopenWithNewSecret(id: string): Promise<void> {
  const server = open.get(id);
  if (!server) return;
  // The replacement has a new in-memory voice table and MediaLink. Clear the old call intent so watchVoice
  // can resume the saved call against that replacement rather than leaving an empty, apparently joined view.
  if (call()?.workspaceId === id) await leaveVoice(false);
  await closeForReopen(id, server);
  const entry = (await joinedWorkspaces(me())).find((item) => item.id === id);
  if (entry) await reopen(id, entry);
}

// Left on another device of the account. Without data here there is nothing to lose, so it goes; with data the user
// decides, as this may be the last copy. One being joined again here is left alone.
const askedToFollow = new Set<string>();
function followLeave(id: string): void {
  const server = open.get(id);
  if (!server || server.entry.inviteToken || rejoined.has(id) || keptHere.ids(me().id).has(id)) return;
  if (server.ledger.owner === null) {
    void leaveServerless(id, true, false).catch((e) => console.warn(`Workspace ${id} left elsewhere wasn't removed:`, e));
    return;
  }
  if (askedToFollow.has(id)) return;
  askedToFollow.add(id);
  const name = workspaces.byId[id]?.info.name || knownWorkspaceName(id) || "A workspace";
  showNotice(`You left ${name} on another device`, "Leave it here too? Deleting its data removes this device's copy, which may be the last one.", [
    { label: "Leave", run: () => void leaveServerless(id, true, false) },
    { label: "Leave and delete data", run: () => void leaveServerless(id, false, false) },
    { label: "Keep it here", run: () => keptHere.add(me().id, id) },
  ]);
}

// Joined on purpose in this run, so a "left" still in the account's list is out of date.
const rejoined = new Set<string>();

// Adds a workspace created or joined here to the account's list, for its other devices.
export function listWorkspace(entry: WorkspaceEntry): void {
  rejoined.add(entry.id);
  leftHere.remove(me().id, entry.id);
  recordSecret(entry);
}

// Joined with a code without the room secret: listed once a member handed it over (onSecretChange), so the account's
// other devices never open it with none.
function recordSecret(entry: WorkspaceEntry): void {
  if (!entry.secret) return;
  updateList((current) => {
    const left = current?.servers.some((saved) => saved.id === entry.id && saved.left);
    return left && !rejoined.has(entry.id) && !entry.inviteToken ? null : withEntry(current, listedEntry(entry, knownWorkspaceName(entry.id)));
  });
}

// Remembered here first: when the list can't be changed now, the next sync does it.
function recordLeft(id: string): void {
  rejoined.delete(id);
  leftHere.add(me().id, id);
  keptHere.remove(me().id, id);
  updateList((current) => withEntry(current, { id, secret: "", at: Date.now(), left: true }));
}

function updateList(change: (current: SavedServers | null) => SavedServers | null): void {
  // An offline account has no user server to keep the list on.
  if (devBuild || me().offline || me().offlineMode) return;
  void updateVault<SavedServers>(listVault, change).catch((e) => console.warn("The account's server list wasn't updated:", e));
}

// `folder`: where on this computer the workspace is kept (desktop); the app's storage without one.
export async function createServerless(name: string, folder?: Folder): Promise<void> {
  const server = await createWorkspace(me(), name, folder);
  attach(server);
  listWorkspace(server.entry);
  showServer(server.entry.id);
}

export async function joinServerless(code: string, folder?: Folder): Promise<void> {
  const server = await joinWorkspace(me(), code, folder);
  attach(server);
  listWorkspace(server.entry);
  showServer(server.entry.id);
}

// From a folder that holds a workspace's data (`desktop.storage.pickExisting`); `code` when the folder has no secret.
export async function importServerless(folder: ExistingFolder, code?: string): Promise<void> {
  const server = await importWorkspace(me(), folder, code);
  attach(server);
  listWorkspace(server.entry);
  showServer(server.entry.id);
}

// `note`: post "<name> left" in the welcome channel first (not when the account was kicked).
export const leaveQuestion = (name: string, keepData: boolean) => keepData
  ? `Leave ${name}? Everything stays saved on this computer, so you can come back to it later.`
  : `Leave ${name} and delete it from this computer? Other members keep their copy.`;

export async function leaveServerless(id: string, keepData: boolean, note = true): Promise<void> {
  const server = open.get(id);
  if (!server) return;
  // Before anything that can take long or fail: a leave the list never heard of brings the workspace back.
  recordLeft(id);
  if (note) await postMemberNote(server, { kind: "leave" });
  if (call()?.workspaceId === id) await leaveVoice();
  const wasShown = current()?.workspaceId === id;
  closeTabs(tabs().filter((t) => tabLocation(t)?.workspaceId === id).map((t) => t.id));
  removeWorkspace(id);
  forgetRoles(id);
  forgetCustomEmoji(id);
  forgetNodes(id);
  stopHistoryNotices(id);
  open.delete(id);
  setVersion((v) => v + 1);
  const leaving = leaveWorkspace(me(), server, keepData);
  const next = workspaces.order[0];
  if (next && (wasShown || !current())) showServer(next);
  await leaving;
}

// Kicked or banned: this device leaves the workspace and forgets its invite (here and in the account's list, so its
// other computers leave too). After a kick, joining again needs an invite; after a ban it can't be joined.
async function removedFrom(id: string, why: Removal): Promise<void> {
  const name = workspaces.byId[id]?.info.name || "a workspace";
  const who = why.by === null ? null : member(id, why.by).displayName;
  await leaveServerless(id, false, false);
  const title = why.banned ? `You are banned from ${name}` : `You were removed from ${name}`;
  const text = why.banned
    ? `${who ? `${who} banned you` : "You were banned"}. Changes you make there are refused, so the workspace was removed from this app.`
    : `${who ? `${who} removed you` : "You were removed"}. You can join again with an invite.`;
  showNotice(title, text);
  notify({ kind: "workspace", tag: `removed:${id}`, title, body: text });
}

// Moves the workspace's data to another folder: it is closed (leaving a call in it), moved, and opened again from
// there. Its tabs stay; their views come back once it is open. If the move fails it reopens where it was.
export async function relocateServerless(id: string, folder: Folder): Promise<string> {
  const server = open.get(id);
  if (!server) throw new Error("That workspace isn't open.");
  if (call()?.workspaceId === id) await leaveVoice();
  const name = workspaces.byId[id]?.info.name ?? "";
  await closeForReopen(id, server);
  // The move's own result or error is what the caller gets; opening again is a separate step that is only told.
  let moved: string;
  try {
    moved = await moveWorkspace(server.entry, folder, name);
  } catch (e) {
    await reopen(id, server.entry);
    throw e;
  }
  if (!(await reopen(id, server.entry)))
    showNotice(`${name || "The workspace"} moved`, "Its data is in the new folder, but it didn't open again. Restart the app to open it.");
  return moved;
}

// Resolves once the workspace has caught up with the members it found (at once when it is alone), and no new changes
// arrived for a moment, so what it reads is what the others have; false if it closes first.
export async function whenCaughtUp(id: string, quietMs = 3000): Promise<boolean> {
  for (;;) {
    const server = open.get(id);
    if (!server) return false;
    if (server.sync.isCaughtUp()) break;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  const ledger = open.get(id)?.ledger;
  if (!ledger) return false;
  await new Promise<void>((resolve) => {
    let timer = setTimeout(done, quietMs);
    const stop = ledger.subscribe(() => {
      clearTimeout(timer);
      timer = setTimeout(done, quietMs);
    });
    function done() {
      stop();
      resolve();
    }
  });
  return open.has(id);
}

export function isServerless(id: string): boolean {
  version();
  return open.has(id);
}

// An invite's code: the workspace and the token, no room secret (it would go stale with the next kick or ban).
export function workspaceInvite(id: string, token?: string): string | null {
  return token ? inviteCode(id, token) : null;
}

// Adds a node to a workspace from the code it printed (Workspace settings > Nodes > Add a node; p2p/pair.ts): checks
// the node's key, adds its row authorized (with its invite page's path, "" for none) and sends it the workspace. The
// node needs no invite. `step` says what is happening, for the form.
export async function addNode(id: string, codeText: string, page: string, step: (text: string) => void = () => {}): Promise<void> {
  const server = open.get(id);
  if (!server) throw new Error("That workspace isn't open.");
  const code = parseNodeCode(codeText);
  if (!code) throw new Error("That isn't a node's code: it starts with mwn1 (run `makework-node code` on the node).");
  if (!validPagePath(page)) throw new Error(pagePathRule);
  if (!server.entry.secret) throw new Error("This workspace isn't connected yet. Try again once it is.");
  const signedIn = me();
  const agreementKey = accountAgreementKey();
  if (!agreementKey || !signedIn.publicKey.x || !signedIn.publicKey.y)
    throw new Error("This account can't seal the workspace for the node on this device.");
  await loadTurn();
  const { roomId, config } = pairRoom(code);
  const room = joinRoom({ ...config, get turnConfig() { return currentTurn(); } }, roomId);
  try {
    step("Looking for the node…");
    await pairWithNode(room, code, {
      id: signedIn.id, publicKey: { x: signedIn.publicKey.x, y: signedIn.publicKey.y }, privateKey: accountKey(), agreementKey,
    }, {
      onKey: () => step("Adding the node…"),
      authorize: async (key) => {
        await server.api.plugin("nodes").call("add", { user_id: userNumberOf(code.id), key_x: key.x, key_y: key.y, page });
        await server.ledger.flush();
        step("Sending it the workspace…");
      },
      workspace: () => ({
        workspace: id, name: workspaces.byId[id]?.info.name ?? "", secret: server.entry.secret,
        generation: server.entry.generation ?? 0, recoverySecrets: server.entry.recoverySecrets ?? [],
      }),
    });
  } finally {
    void room.leave();
  }
}

export async function rotateWorkspaceSecret(id: string): Promise<{ missed: number }> {
  const server = open.get(id);
  if (!server) throw new Error("That workspace isn't open.");
  return server.rotateSecret();
}

// "<name> was kicked by <you>" in the workspace's welcome channel.
export async function postKickNote(id: string, userId: number, name: string, ban = false): Promise<void> {
  const server = open.get(id);
  if (server) await postMemberNote(server, { kind: "kick", userId, name, ban });
}

// Everything connected right now: the devices of members, yours too, and nodes (members: core/members.ts `onlineMembers`).
export function onlinePeers(id: string): number {
  version();
  return open.get(id)?.sync.peers() ?? 0;
}

export function syncProgress(id: string): SyncProgress | undefined {
  version();
  return open.get(id)?.sync.progress();
}

// Whether there is anyone else to sync with: another member, or a node.
export function peopleElsewhere(id: string): boolean {
  version();
  const ledger = open.get(id)?.ledger;
  return !!ledger && ledger.select("members", "members_profiles", {}).some((row) => row.user_id !== ledger.me);
}

// Connected members that have this workspace's data to give.
export function peersWithData(id: string): number {
  version();
  return open.get(id)?.sync.peersWithData() ?? 0;
}

// A member's account id (their user id is its first 6 bytes), or null when nothing here holds their key.
export function accountIdOf(id: string, userId: number): string | null {
  const ledger = open.get(id)?.ledger;
  return (ledger && publicKeysOf(ledger).get(userId)?.id) ?? null;
}

// The workspace's signed log, for features that work on its tables directly (channel export and import).
export function workspaceLedger(id: string): Ledger | null {
  return open.get(id)?.ledger ?? null;
}
