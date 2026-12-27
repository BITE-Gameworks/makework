// Private messages between two accounts. Each message is sealed for the pair (dm/crypto.ts) and goes straight to
// the other side while both are online (dm/link.ts); otherwise it waits on the user server until the recipient's
// app picks it up and confirms it, which deletes it there. Attached files never leave the sender's computer
// until the recipient downloads them from it, while both are online.
//
// Conversations are kept per account on this device: the list in localStorage, the messages in IndexedDB. The
// account's devices bring each other up to date while two of them are online (dm/devices.ts).
//
// The main window runs all of this. A view window showing a conversation (decision 0031) opens no rooms and polls
// nothing: it shows what this device stored and what the main window tells it, and asks the main window to act
// (dm/windows.ts).
import { withoutQuotes } from "../messaging/quotes";
import { batch, createEffect, createRoot, createSignal, getOwner, runWithOwner } from "solid-js";
import { createStore, produce, reconcile } from "solid-js/store";
import { account, accountAgreementKey, accountKey, missingKeyAdvice } from "../core/account";
import { markPresent, refHash } from "../core/content";
import { dbLastWhere, dbGet, dbGetRange, dbDeleteRange, dbPut, prefixRange } from "../core/db";
import { base64url } from "../core/identity";
import type { Upload } from "../core/files";
import { current, messagesHome, openConversation } from "../core/navigation";
import { notify } from "../core/notifier";
import { onOnlineStatusChange, sharedPresenceStatus } from "../core/onlineStatus";
import { canPopOutWindows, closeWindow, isPopout, openInWindow } from "../core/popout";
import type { SharedPresenceStatus } from "../core/presence";
import { readJson, writeJson } from "../core/storage";
import {
  cancelScheduledMessages, confirmMessages, findAccount, findPerson, leaveMessage, scheduleMessage as scheduleOnServer, serverFeatures,
  waitingMessages, type PublicAccount, type Signer, UserServerError,
} from "../core/userServer";
import { encodeEmoji } from "../markdown/emoji";
import { registerScheduler, type ScheduledMessage } from "../messaging/scheduled";
import { playSound } from "../theme/sounds";
import { applyRelations, changeFriend, mayMessage, relations, setAllowStrangers, takeRelations } from "./friends";
import { pairKeys, seal, unseal, isSealed, type Attachment, type Change, type PairKeys, type Payload, type Sealed } from "./crypto";
import { PairLink } from "./link";
import { DeviceLink, type DeviceMessage, type DeviceSummary } from "./devices";
import { askMain, windowLinkFor, type MainCalls, type MessageRef, type ToViews, type WindowLink } from "./windows";

export type { Attachment };

export interface Conversation {
  // The other account.
  id: string;
  username: string;
  displayName: string;
  color: string;
  avatar: string;
  publicKey: { x: string; y: string };
  lastAt: number;
  lastText: string;
  lastMine?: boolean;
  unread: number;
}

export type MessageStatus = "sending" | "waiting" | "delivered" | "received" | "failed";

export interface DmMessage {
  id: string;
  peer: string;
  mine: boolean;
  at: number;
  text: string;
  attachments: Attachment[];
  status: MessageStatus;
  // Why it wasn't sent, when the user server said.
  error?: string;
  editedAt?: number;
  deleted?: boolean;
  // Emoji shortcode -> the account ids that reacted with it.
  reactions?: Record<string, string[]>;
}

const checkEveryMs = 45_000;
// Rooms are kept open for conversations active this recently, so messages arrive at once.
const liveForMs = 30 * 24 * 3_600_000;
const maxLive = 20;

const [state, setState] = createStore<{ conversations: Conversation[]; messages: Record<string, DmMessage[] | undefined> }>({
  conversations: [],
  messages: {},
});
// Bumped when a room opens or closes, so `isOnline` sees new rooms.
const [linksChanged, setLinksChanged] = createSignal(0);
// Why messages can't be used right now, if they can't.
const [blocked, setBlocked] = createSignal<string | null>(null);

const keys = new Map<string, Promise<PairKeys>>();
const links = new Map<string, PairLink>();
let devices: DeviceLink<Conversation, DmMessage> | null = null;
const connecting = new Map<string, Promise<PairLink>>();
// Own attachments per conversation: what the other side may download from here.
const shared = new Map<string, Set<string>>();
let me: { id: string; signer: Signer; agreementKey: CryptoKey } | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
let checking = false;
let started = false;
let generation = 0;
const onFocus = () => void checkInbox();

// Conversations that notified since they were last read here: more messages from them don't notify on the phone.
const notifiedSinceRead = new Set<string>();

// Main window: its link to view windows, and what each view window shows (window id -> peer, and whether it has
// the focus), so a message read there doesn't count as unread here.
let views: WindowLink | null = null;
let stopServing: (() => void) | undefined;
const viewers = new Map<string, { peer: string; focused: boolean }>();

// View window: the conversation it shows, how it introduces itself to the main window (again when the main window
// restarts), what the main window says of each room and download, and messages that came in while a conversation's
// stored messages were still loading.
let shownPeer: string | undefined;
let greetMain: (() => void) | undefined;
const [mirror, setMirror] = createStore<{
  links: Record<string, { online: boolean; shown: SharedPresenceStatus | null } | undefined>;
  progress: Record<string, number | undefined>;
}>({ links: {}, progress: {} });
const arriving = new Map<string, DmMessage[]>();

export const conversations = () => state.conversations;
export const conversation = (id: string | undefined) => state.conversations.find((c) => c.id === id);
export const messagesWith = (peer: string) => state.messages[peer];
export const isOnline = (peer: string) => {
  if (isPopout()) return mirror.links[peer]?.online ?? false;
  linksChanged();
  return links.get(peer)?.online ?? false;
};
// Online as the other side chose to be shown (dots and labels); `isOnline` is whether messages go straight across.
export const appearsStatus = (peer: string) => {
  if (isPopout()) return mirror.links[peer]?.shown ?? null;
  linksChanged();
  return links.get(peer)?.shownStatus ?? null;
};
export const messagesBlocked = blocked;

export const unreadTotal = () => state.conversations.reduce((sum, c) => sum + c.unread, 0);

// How far the download of an attachment has come, while one runs.
export function downloadProgress(peer: string, hash: string): number | undefined {
  if (isPopout()) return mirror.progress[hash];
  linksChanged();
  return links.get(peer)?.streams.progress(hash);
}

// Starts after sign-in: opens rooms for recent conversations and checks the user server for waiting messages.
export function startMessages(): void {
  if (started || isPopout()) return;
  const signed = account();
  const agreementKey = accountAgreementKey();
  if (!signed) return;
  started = true;
  generation++;
  setState("conversations", readJson<Conversation[]>(listKey(signed.id), []));
  for (const c of state.conversations) {
    if (c.lastText && c.lastMine === undefined) {
      void lastVisible(signed.id, c.id).then((last) => {
        if (last && account()?.id === signed.id && conversation(c.id)?.lastMine === undefined && preview(last) === c.lastText) {
          updateConversation(c.id, { lastMine: last.mine });
        }
      }).catch((error) => console.warn("Could not read message sender", error));
    }
  }
  // Offline accounts have no user server, so they can't be found or messaged.
  if (signed.offline) {
    setBlocked("Create an account to use private messages.");
    return;
  }
  if (signed.offlineMode) {
    setBlocked("Offline mode is on. Choose Online, Do not disturb or Hidden to reconnect.");
    return;
  }
  if (!agreementKey) {
    const advice = missingKeyAdvice();
    setBlocked(advice
      ? `${advice} to use private messages on this computer.`
      : "This account was made before Google accounts were kept in Google Drive, so it can't use private messages.");
    return;
  }
  me = { id: signed.id, signer: { id: signed.id, key: accountKey() }, agreementKey };
  void openDevices(generation);
  const now = Date.now();
  state.conversations.filter((c) => now - c.lastAt < liveForMs).slice(0, maxLive).forEach((c) => void connect(c));
  void refreshProfiles();
  void checkInbox();
  window.addEventListener("focus", onFocus);
}

export function stopMessages(reason?: string): void {
  if (!started && !links.size) return;
  started = false;
  generation++;
  clearTimeout(timer);
  timer = undefined;
  window.removeEventListener("focus", onFocus);
  for (const link of links.values()) link.close();
  links.clear();
  devices?.close();
  devices = null;
  connecting.clear();
  me = null;
  setBlocked(reason ?? null);
  setLinksChanged((n) => n + 1);
}

onOnlineStatusChange(() => {
  const status = sharedPresenceStatus();
  for (const link of links.values()) link.announceStatus(status);
});

// Finds someone on the user server by email or name·tag and opens the conversation with them.
export async function startConversation(query: string): Promise<void> {
  if (!me) throw new Error(blocked() ?? "Not signed in.");
  const found = await findPerson(query, me.signer);
  if (found.id === me.id) throw new Error("That's you.");
  openWith(found);
}

// Opens the conversation with an account known by its id (a workspace's member).
export async function messageAccount(id: string): Promise<void> {
  if (blocked()) throw new Error(blocked()!);
  const known = conversation(id);
  const person = known ? null : await findAccount({ id });
  if (known) openConversation(id);
  else if (person) openWith(person);
  else throw new Error("This account can't be found on your user server.");
}

export function openWith(person: PublicAccount): void {
  if (!conversation(person.id)) addConversation(person);
  if (me) void connect(conversation(person.id)!);
  openConversation(person.id);
}

export async function loadMessages(peer: string): Promise<void> {
  if (isPopout()) return loadStored(peer);
  if (!me || state.messages[peer]) return;
  const stored = await dbGetRange<DmMessage>("messages", prefixRange(`${me.id}:${peer}`));
  setState("messages", peer, stored);
  const c = conversation(peer);
  if (c) void connect(c);
}

export function markRead(peer: string): void {
  notifiedSinceRead.delete(peer);
  if (!conversation(peer)?.unread) return;
  if (isPopout()) {
    // The main window keeps the list: it is saved there and comes back here.
    setState("conversations", (c) => c.id === peer, { unread: 0 });
    void askMain("read", { peer }).catch((e) => console.warn("Not marked as read:", e));
    return;
  }
  updateConversation(peer, { unread: 0 });
}

// `uploads`: files already copied into the content store (messaging/MessageComposer). Done once the message is stored
// here: the delivery goes on by itself and shows in the message's status.
export async function sendMessage(peer: string, text: string, uploads: Upload[]): Promise<void> {
  if (isPopout()) return askMain("send", { peer, text, uploads });
  const c = conversation(peer);
  if (!me || !c) return;
  const attachments: Attachment[] = [];
  for (const { file, url, thumb, width, height } of uploads) {
    const hash = refHash(url)!;
    attachments.push({ hash, name: file.name, size: file.size, type: file.type || "application/octet-stream", thumb, width, height });
    sharedWith(peer).add(hash);
  }
  const message: DmMessage = { id: newId(), peer, mine: true, at: Date.now(), text, attachments, status: "sending" };
  await save(message);
  updateConversation(peer, { lastAt: message.at, lastText: preview(message), lastMine: message.mine });
  void deliver(message).catch((e) => {
    console.warn("Message not sent:", e);
    setStatus(message, "failed");
  });
}

export function editMessage(message: DmMessage, text: string): Promise<void> {
  if (isPopout()) return askMain("edit", { ref: refOf(message), text });
  return sendChange(message, { of: message.id, at: message.at, edit: text });
}

// Deletes it on both sides.
export function deleteMessage(message: DmMessage): Promise<void> {
  if (isPopout()) return askMain("delete", { ref: refOf(message) });
  return sendChange(message, { of: message.id, at: message.at, delete: true });
}

export function react(message: DmMessage, code: string): Promise<void> {
  if (isPopout()) return askMain("react", { ref: refOf(message), code });
  const on = !message.reactions?.[code]?.includes(me?.id ?? "");
  return sendChange(message, { of: message.id, at: message.at, react: code, on });
}

// A change goes like a message (live, else waiting on the user server) and is applied here at once.
async function sendChange(message: DmMessage, change: Change): Promise<void> {
  if (!me) return;
  const c = conversation(message.peer)!;
  const header = { id: newId(), from: me.id, to: c.id, at: Date.now() };
  const sealed = await seal(await keysFor(c), header, { text: "", attachments: [], change } satisfies Payload);
  await applyChange(message.peer, me.id, header.at, change);
  const link = await connect(c);
  if (await link.deliver(sealed)) return;
  await leaveMessage(me.signer, { id: header.id, to: c.id, body: JSON.stringify(sealed) });
}

async function applyChange(peer: string, from: string, at: number, change: Change): Promise<void> {
  const key = keyOf({ peer, at: change.at, id: change.of });
  const stored = await dbGet<DmMessage>("messages", key);
  if (!stored) return;
  const author = stored.mine ? me!.id : peer;
  let next: DmMessage;
  if ("react" in change) {
    const reactions = { ...stored.reactions };
    const by = (reactions[change.react] ?? []).filter((id) => id !== from);
    if (change.on) by.push(from);
    if (by.length) reactions[change.react] = by;
    else delete reactions[change.react];
    next = { ...stored, reactions };
  } else if (from !== author || stored.deleted) {
    return;
  } else if ("delete" in change) {
    next = { ...stored, deleted: true, text: "", attachments: [], reactions: {} };
  } else {
    // An older edit arriving late (from the user server) doesn't undo a newer one.
    if ((stored.editedAt ?? 0) > at) return;
    next = { ...stored, text: change.edit, editedAt: at };
  }
  await dbPut("messages", next, key);
  tellViews(next);
  pushToDevices(next);
  if (state.messages[peer]) setState("messages", peer, (m) => m.id === change.of, reconcile(next));
  const c = conversation(peer);
  if (c && !("react" in change) && change.at >= c.lastAt) await refreshPreview(peer);
}

function lastVisible(accountId: string, peer: string) {
  return dbLastWhere<DmMessage>("messages", prefixRange(`${accountId}:${peer}`), (message) => !message.deleted);
}

// The conversation list shows the newest message that is still there.
async function refreshPreview(peer: string): Promise<void> {
  const last = await lastVisible(me!.id, peer);
  updateConversation(peer, { lastText: last ? preview(last) : "", lastMine: last?.mine });
}

// Scheduled private messages wait sealed on the user server, which hands them over at their time, also while this
// app is closed. Here they only join the conversation once due.
let scheduling: Promise<boolean> | null = null;
const serverSchedules = () => (scheduling ??= serverFeatures().then((f) => f.scheduledMessages, () => {
  scheduling = null;
  return false;
}));

const scheduledText = (m: ScheduledMessage) => encodeEmoji(m.text.trim());

async function recordScheduled(m: ScheduledMessage): Promise<void> {
  const peer = String(m.target.peer);
  const message: DmMessage = { id: m.id, peer, mine: true, at: m.at, text: scheduledText(m), attachments: [], status: "waiting" };
  if (await dbGet("messages", keyOf(message))) return;
  await save(message);
  const c = conversation(peer);
  if (c) updateConversation(peer, { lastAt: Math.max(c.lastAt, message.at), lastText: preview(message), lastMine: message.mine });
}

async function takeBack(m: ScheduledMessage): Promise<boolean> {
  if (!me) throw new Error("Private messages are unavailable.");
  return (await cancelScheduledMessages(me.signer, [m.id])).includes(m.id);
}

registerScheduler("dm", {
  async schedule(m) {
    const c = conversation(String(m.target.peer));
    if (!me || !c) throw new Error("Private messages are unavailable.");
    if (!(await serverSchedules())) throw new Error("Your user server can't schedule messages yet.");
    const sealed = await seal(await keysFor(c), { id: m.id, from: me.id, to: c.id, at: m.at },
      { text: scheduledText(m), attachments: [] } satisfies Payload);
    await scheduleOnServer(me.signer, { id: m.id, to: c.id, body: JSON.stringify(sealed), deliverAt: m.at });
  },
  async due(m) {
    if (!me) return false;
    await recordScheduled(m);
    return true;
  },
  async cancel(m) {
    if (!(await takeBack(m))) throw new Error("It was sent already.");
  },
  async sendNow(m) {
    if (!me) return false;
    if (await takeBack(m)) await sendMessage(String(m.target.peer), scheduledText(m), []);
    else await recordScheduled(m);
    return true;
  },
});

// Sends a message that couldn't be sent again.
export function retry(message: DmMessage): Promise<void> {
  if (isPopout()) return askMain("retry", { ref: refOf(message) });
  return deliver(message);
}

// Downloads an attachment from the other side (both must be online).
export async function downloadAttachment(peer: string, attachment: Attachment): Promise<string> {
  if (isPopout()) return askMain("download", { peer, attachment: plain(attachment) });
  const link = links.get(peer);
  if (!link?.online) return `${conversation(peer)?.displayName ?? "They"} must be online to send it.`;
  const stopTelling = tellProgress(link, attachment.hash);
  const result = await link.download(attachment.hash).finally(stopTelling);
  if (result === "done") {
    // View windows check for content once: this tells them it is stored.
    views?.toViews({ kind: "downloaded", hash: attachment.hash });
    return "";
  }
  if (result === "busy") return "They are sending another file. Try again in a moment.";
  if (result === "missing") return "It isn't on their computer any more.";
  return result === "cancelled" ? "" : "The download stopped. Try again.";
}

// Forgets the conversation and its messages on this computer.
export async function deleteConversation(peer: string): Promise<void> {
  if (isPopout()) return askMain("forget", { peer });
  if (!me) return;
  closeConversationLink(peer);
  keys.delete(peer);
  writeForgotten({ ...readForgotten(), [peer]: Date.now() });
  await dbDeleteRange("messages", prefixRange(`${me.id}:${peer}`));
  batch(() => {
    setState("conversations", (list) => list.filter((c) => c.id !== peer));
    setState("messages", peer, undefined);
  });
  saveList();
  views?.toViews({ kind: "forgotten", peer });
  if (current()?.peer === peer) openConversation("");
}

async function deliver(message: DmMessage) {
  if (!me) return;
  const c = conversation(message.peer)!;
  setStatus(message, "sending");
  const sealed = await seal(await keysFor(c), { id: message.id, from: me.id, to: c.id, at: message.at },
    { text: message.text, attachments: message.attachments } satisfies Payload);
  const link = await connect(c);
  if (await link.deliver(sealed)) return setStatus(message, "delivered");
  try {
    await leaveMessage(me.signer, { id: message.id, to: c.id, body: JSON.stringify(sealed) });
    setStatus(message, "waiting");
  } catch (e) {
    if (!(e instanceof UserServerError)) console.warn("Message not sent:", e);
    setStatus(message, "failed", e instanceof UserServerError && !e.offline ? e.message : undefined);
  }
}

type Received = "stored" | "invalid" | "later";

async function receive(sealed: Sealed): Promise<Received> {
  if (!me || (sealed.to !== me.id && sealed.from !== me.id)) return "invalid";
  const mine = sealed.from === me.id;
  const peer = mine ? sealed.to : sealed.from;
  if (!mine && !mayMessage(peer)) return "invalid";
  if (!conversation(peer)) {
    let found: PublicAccount | null;
    try {
      found = await findAccount({ id: peer });
    } catch {
      return "later";
    }
    if (!found) return "invalid";
    addConversation(found);
  }
  const c = conversation(peer)!;
  const payload = await unseal(await keysFor(c), sealed);
  if (!payload) return "invalid";
  if (payload.change) {
    await applyChange(peer, sealed.from, sealed.at, payload.change);
    return "stored";
  }
  if (await dbGet("messages", keyOf({ peer, at: sealed.at, id: sealed.id }))) return "stored";
  const message: DmMessage = {
    id: sealed.id, peer, mine, at: sealed.at, text: payload.text, attachments: payload.attachments, status: mine ? "delivered" : "received",
  };
  if (mine) message.attachments.forEach((a) => sharedWith(peer).add(a.hash));
  await save(message);
  const looking = isLooking(peer);
  updateConversation(peer, {
    lastAt: Math.max(c.lastAt, message.at), lastText: preview(message), lastMine: message.mine, unread: mine || looking ? c.unread : c.unread + 1,
  });
  if (!mine && !looking) {
    playSound("notification");
    const shown = notify({
      kind: "message", again: notifiedSinceRead.has(peer), tag: `dm:${peer}`, title: c.displayName, body: preview(message),
      icon: c.avatar.startsWith("data:") ? c.avatar : undefined, onClick: () => showConversation(peer),
    });
    if (shown) notifiedSinceRead.add(peer);
  }
  void connect(c);
  return "stored";
}

// Picks up messages waiting on the user server, then confirms them so they are deleted there.
async function checkInbox(): Promise<void> {
  if (!me || checking) return;
  checking = true;
  clearTimeout(timer);
  try {
    const { messages: waiting, relations } = await waitingMessages(me.signer);
    applyRelations(relations);
    updateProfiles([...relations.friends, ...relations.incoming, ...relations.outgoing, ...relations.blocked]);
    const done: string[] = [];
    for (const m of waiting) {
      let sealed: unknown;
      try {
        sealed = JSON.parse(m.body);
      } catch {
        sealed = null;
      }
      const result = isSealed(sealed) && sealed.id === m.id && sealed.from === m.from ? await receive(sealed) : "invalid";
      if (result !== "later") done.push(m.id);
    }
    if (done.length) await confirmMessages(me.signer, done);
    if (waiting.length >= 200) {
      checking = false;
      return checkInbox();
    }
  } catch (e) {
    // Offline, or the account isn't on the user server yet: tried again later.
    if (!(e instanceof UserServerError)) console.warn("Checking for messages failed:", e);
  } finally {
    checking = false;
    if (me) timer = setTimeout(() => void checkInbox(), checkEveryMs);
  }
}

// The room of this account's own devices, which bring each other up to date (dm/devices.ts).
async function openDevices(openedIn: number): Promise<void> {
  const signed = me;
  const { x, y } = account()?.publicKey ?? {};
  if (!signed || !x || !y) return;
  const own = await pairKeys(signed.agreementKey, signed.id, { id: signed.id, publicKey: { x, y } });
  if (me !== signed || generation !== openedIn) return;
  devices = new DeviceLink(own, { summary: deviceSummary, read: readForDevice, takeSummary: takeDeviceSummary, take: takeFromDevice });
}

function pushToDevices(message: DmMessage) {
  if (devices && me) devices.push({ key: deviceKey(message), message: plain(message) });
}

async function deviceSummary(): Promise<DeviceSummary<Conversation>> {
  const versions: Record<string, string> = {};
  if (!me) return { conversations: [], versions, forgotten: {} };
  for (const m of await dbGetRange<DmMessage>("messages", prefixRange(`${me.id}:`))) versions[deviceKey(m)] = versionOf(m);
  return { conversations: plain(state.conversations), versions, forgotten: readForgotten() };
}

async function readForDevice(wanted: string[]): Promise<DeviceMessage<DmMessage>[]> {
  const found: DeviceMessage<DmMessage>[] = [];
  for (const key of wanted) {
    if (!me) break;
    const message = await dbGet<DmMessage>("messages", `${me.id}:${key}`);
    if (message) found.push({ key, message });
  }
  return found;
}

// Conversations forgotten on another device are forgotten here too, unless a newer message came since; the other
// device's conversations that are new here are added.
async function takeDeviceSummary(summary: DeviceSummary<Conversation>): Promise<void> {
  if (!me) return;
  const forgotten = readForgotten();
  for (const [peer, at] of Object.entries(summary.forgotten ?? {})) {
    if (typeof at !== "number" || (forgotten[peer] ?? 0) >= at) continue;
    const c = conversation(peer);
    if (c && c.lastAt <= at) await deleteConversation(peer);
    forgotten[peer] = at;
  }
  writeForgotten(forgotten);
  const added = summary.conversations.filter((c) => isConversation(c) && c.id !== me?.id && !conversation(c.id) && (forgotten[c.id] ?? -1) < c.lastAt);
  if (!added.length) return;
  setState("conversations", (list) => [...list, ...added.map((c) => ({ ...c, unread: 0 }))].sort((a, b) => b.lastAt - a.lastAt));
  saveList();
}

async function takeFromDevice(list: DeviceMessage<DmMessage>[]): Promise<void> {
  const changed = new Set<string>();
  for (const item of list) {
    const m = item?.message;
    if (!me || !isDmMessage(m) || m.peer === me.id || deviceKey(m) !== item.key) continue;
    if ((readForgotten()[m.peer] ?? -1) >= m.at) continue;
    if (!conversation(m.peer)) {
      const found = await findAccount({ id: m.peer }).catch(() => null);
      if (!found || conversation(m.peer)) continue;
      addConversation(found);
    }
    const key = keyOf(m);
    const stored = await dbGet<DmMessage>("messages", key);
    const next = stored ? mergeCopies(stored, m) : copyFromDevice(m);
    if (!next) continue;
    await dbPut("messages", next, key);
    tellViews(next);
    if (next.mine) next.attachments.forEach((a) => sharedWith(next.peer).add(a.hash));
    if (state.messages[next.peer]) {
      if (stored) setState("messages", next.peer, (x) => x.id === next.id, reconcile(next));
      else setState("messages", next.peer, produce((all) => {
        if (all!.some((x) => x.id === next.id)) return;
        all!.push(next);
        all!.sort((a, b) => a.at - b.at);
      }));
    }
    changed.add(next.peer);
  }
  for (const peer of changed) {
    const newest = (await dbGetRange<DmMessage>("messages", prefixRange(`${me!.id}:${peer}`))).at(-1);
    if (newest) updateConversation(peer, { lastAt: Math.max(conversation(peer)?.lastAt ?? 0, newest.at) });
    await refreshPreview(peer);
  }
}

// A message that came from another device and isn't here yet: one still being sent there waits like one left on
// the user server.
function copyFromDevice(m: DmMessage): DmMessage {
  const status: MessageStatus = !m.mine ? "received" : m.status === "delivered" || m.status === "failed" ? m.status : "waiting";
  return {
    id: m.id, peer: m.peer, mine: m.mine, at: m.at, text: m.text, attachments: m.attachments, status,
    ...(m.editedAt ? { editedAt: m.editedAt } : {}), ...(m.deleted ? { deleted: true } : {}), ...(m.reactions ? { reactions: m.reactions } : {}),
  };
}

// Two devices' copies of one message: a delete wins, then the newer edit, and reactions on either. Null when this
// copy already has everything.
function mergeCopies(stored: DmMessage, other: DmMessage): DmMessage | null {
  if (stored.deleted) return null;
  if (other.deleted) return { ...stored, deleted: true, text: "", attachments: [], reactions: {} };
  let next = stored;
  if ((other.editedAt ?? 0) > (stored.editedAt ?? 0)) next = { ...next, text: other.text, editedAt: other.editedAt };
  const reactions = { ...stored.reactions };
  for (const [code, by] of Object.entries(other.reactions ?? {})) {
    if (!Array.isArray(by)) continue;
    const all = [...new Set([...(reactions[code] ?? []), ...by])];
    if (all.length !== (reactions[code]?.length ?? 0)) reactions[code] = all;
  }
  if (reactionsText(reactions) !== reactionsText(stored.reactions)) next = { ...next, reactions };
  if (stored.mine && stored.status !== "delivered" && other.status === "delivered") next = { ...next, status: "delivered", error: undefined };
  return next === stored ? null : next;
}

const reactionsText = (reactions: DmMessage["reactions"]) =>
  Object.entries(reactions ?? {}).filter(([, by]) => by.length).map(([code, by]) => `${code}=${[...by].sort().join(",")}`).sort().join(";");
const versionOf = (m: DmMessage) => `${m.editedAt ?? 0}|${m.deleted ? 1 : 0}|${reactionsText(m.reactions)}`;
// A message's key in this account's store, without the account: the same on every device of the account.
const deviceKey = (m: MessageRef) => keyOf(m).slice(me!.id.length + 1);

function isConversation(value: unknown): value is Conversation {
  const c = value as Conversation;
  return typeof c?.id === "string" && typeof c.username === "string" && typeof c.displayName === "string"
    && typeof c.lastAt === "number" && typeof c.publicKey?.x === "string" && typeof c.publicKey?.y === "string";
}

function isDmMessage(value: unknown): value is DmMessage {
  const m = value as DmMessage;
  return typeof m?.id === "string" && typeof m.peer === "string" && typeof m.at === "number" && typeof m.mine === "boolean"
    && typeof m.text === "string" && Array.isArray(m.attachments);
}

const readForgotten = () => (me ? readJson<Record<string, number>>(forgottenKey(me.id), {}) : {});
const writeForgotten = (forgotten: Record<string, number>) => me && writeJson(forgottenKey(me.id), forgotten);

// The room with this conversation's other side.
function connect(c: Conversation): Promise<PairLink> {
  let link = connecting.get(c.id);
  if (!link) {
    link = open(c, generation);
    connecting.set(c.id, link);
    void link.catch(() => {
      if (connecting.get(c.id) === link) connecting.delete(c.id);
    });
  }
  return link;
}

async function open(c: Conversation, openedIn: number): Promise<PairLink> {
  const signed = me;
  if (!signed) throw new Error("Private messages are unavailable.");
  const pair = await keysFor(c);
  const stored = await dbGetRange<DmMessage>("messages", prefixRange(`${signed.id}:${c.id}`));
  if (me !== signed || generation !== openedIn) throw new Error("Private messages were disconnected.");
  stored.filter((m) => m.mine).forEach((m) => m.attachments.forEach((a) => sharedWith(c.id).add(a.hash)));
  const link = new PairLink(pair, signed.id, c.id, (hash) => sharedWith(c.id).has(hash), async (sealed) => (await receive(sealed)) === "stored", sharedPresenceStatus);
  links.set(c.id, link);
  setLinksChanged((n) => n + 1);
  return link;
}

function keysFor(c: Conversation): Promise<PairKeys> {
  let pair = keys.get(c.id);
  if (!pair) {
    pair = pairKeys(me!.agreementKey, me!.id, c);
    keys.set(c.id, pair);
  }
  return pair;
}

// Names, usernames and pictures change; ids and keys don't.
async function refreshProfiles() {
  for (const c of state.conversations) {
    try {
      const found = await findAccount({ id: c.id });
      if (found) updateProfiles([found]);
    } catch {
      return;
    }
  }
}

function updateProfiles(people: PublicAccount[]) {
  for (const person of people) {
    if (conversation(person.id)) setState("conversations", (c) => c.id === person.id, profileOf(person));
  }
  saveList();
}

// Blocking closes the room, so nothing more arrives from them live; it opens again with the conversation.
export function closeConversationLink(peer: string): void {
  if (isPopout()) {
    void askMain("closeLink", { peer }).catch((e) => console.warn("Room not closed:", e));
    return;
  }
  links.get(peer)?.close();
  links.delete(peer);
  connecting.delete(peer);
  setLinksChanged((n) => n + 1);
}

function addConversation(found: PublicAccount) {
  const forgotten = readForgotten();
  if (found.id in forgotten) {
    delete forgotten[found.id];
    writeForgotten(forgotten);
  }
  setState("conversations", (list) => [
    { id: found.id, publicKey: found.publicKey, lastAt: Date.now(), lastText: "", unread: 0, ...profileOf(found) },
    ...list,
  ]);
  saveList();
}

function profileOf(found: PublicAccount) {
  return {
    username: found.username, displayName: found.profile.displayName || found.username, color: found.profile.color,
    avatar: found.profile.avatar || `gen:${found.username}`,
  };
}

function updateConversation(peer: string, changes: Partial<Conversation>) {
  setState("conversations", (c) => c.id === peer, changes);
  setState("conversations", (list) => [...list].sort((a, b) => b.lastAt - a.lastAt));
  saveList();
}

async function save(message: DmMessage) {
  const stored = { ...message, attachments: [...message.attachments] };
  await dbPut("messages", stored, keyOf(message));
  tellViews(stored);
  pushToDevices(stored);
  if (!state.messages[message.peer]) return;
  setState("messages", message.peer, produce((list) => {
    if (!list || list.some((m) => m.id === message.id)) return;
    list.push(message);
    list.sort((a, b) => a.at - b.at);
  }));
}

function setStatus(message: DmMessage, status: MessageStatus, error?: string) {
  const stored = { ...message, attachments: [...message.attachments], status, error };
  void dbPut("messages", stored, keyOf(message)).then(() => tellViews(stored));
  // A view window's message can be sent while this window hasn't loaded the conversation.
  if (state.messages[message.peer]) setState("messages", message.peer, (m) => m.id === message.id, { status, error });
}

function sharedWith(peer: string): Set<string> {
  let set = shared.get(peer);
  if (!set) shared.set(peer, (set = new Set()));
  return set;
}

// Whether the conversation shows in a window that has the focus: this one, or a view window.
function isLooking(peer: string): boolean {
  const here = current();
  if (document.hasFocus() && here?.workspaceId === messagesHome && here.peer === peer) return true;
  return [...viewers.values()].some((viewer) => viewer.focused && viewer.peer === peer);
}

function preview(message: DmMessage): string {
  const text = withoutQuotes(message.text).replace(/\s+/g, " ").trim();
  if (text) return text.slice(0, 120);
  const n = message.attachments.length;
  return n === 1 ? message.attachments[0].name : `${n} files`;
}

function saveList() {
  if (me ?? account()) writeJson(listKey((me ?? { id: account()!.id }).id), state.conversations);
  views?.toViews({ kind: "list", conversations: plain(state.conversations) });
}

const listKey = (accountId: string) => `mw.conversations.${accountId}`;
const forgottenKey = (accountId: string) => `mw.forgottenConversations.${accountId}`;
const keyOf = (m: MessageRef) => `${me!.id}:${m.peer}:${String(m.at).padStart(15, "0")}:${m.id}`;
const newId = () => base64url(crypto.getRandomValues(new Uint8Array(16)));
const refOf = (m: MessageRef): MessageRef => ({ peer: m.peer, id: m.id, at: m.at });
// A copy that can go to another window: what comes from the store here is a proxy, which can't be cloned.
const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

function tellViews(message: DmMessage) {
  views?.toViews({ kind: "message", message: plain(message) });
}

// What view windows ask of the main window, done with the same functions as here.
const mainCalls: MainCalls = {
  send: ({ peer, text, uploads }) => sendMessage(peer, text, uploads),
  edit: ({ ref, text }) => withStored(ref, (m) => editMessage(m, text)),
  delete: ({ ref }) => withStored(ref, deleteMessage),
  react: ({ ref, code }) => withStored(ref, (m) => react(m, code)),
  retry: ({ ref }) => withStored(ref, retry),
  download: ({ peer, attachment }) => downloadAttachment(peer, attachment),
  read: async ({ peer }) => markRead(peer),
  forget: ({ peer }) => deleteConversation(peer),
  closeLink: async ({ peer }) => closeConversationLink(peer),
  friend: ({ action, id }) => changeFriend(action, id),
  allowStrangers: ({ allow }) => setAllowStrangers(allow),
};

async function withStored(ref: MessageRef, act: (message: DmMessage) => Promise<void>): Promise<void> {
  if (!me) throw new Error(blocked() ?? "Private messages are unavailable.");
  const stored = await dbGet<DmMessage>("messages", keyOf(ref));
  if (stored) await act(stored);
}

// Tells view windows how far a download has come while it runs; returns the stop.
function tellProgress(link: PairLink, hash: string): () => void {
  const to = views;
  if (!to) return () => {};
  const stop = createRoot((dispose) => {
    createEffect(() => to.toViews({ kind: "progress", hash, value: link.streams.progress(hash) }));
    return dispose;
  });
  return () => {
    stop();
    to.toViews({ kind: "progress", hash, value: undefined });
  };
}

// A conversation from a notification: its view window comes forward if it has one, else it opens here.
function showConversation(peer: string) {
  if ([...viewers.values()].some((viewer) => viewer.peer === peer)) openInWindow({ workspaceId: messagesHome, channelId: null, peer });
  else openConversation(peer);
}

// Main window: lets view windows show conversations and act on them through this window. Runs while signed in,
// also while messages are blocked, so view windows can say why.
export function serveViewWindows(): void {
  const signed = account();
  if (isPopout() || !signed || !canPopOutWindows()) return;
  stopServing?.();
  viewers.clear();
  const link = (views = windowLinkFor(signed.id));
  stopServing = createRoot((dispose) => {
    const owner = getOwner();
    // Peers whose room state view windows get, each from its own effect.
    const followed = new Set<string>();
    const tellLink = (peer: string) => link.toViews({ kind: "link", peer, online: isOnline(peer), shown: appearsStatus(peer) });
    const follow = (peer: string) => {
      if (followed.has(peer)) return tellLink(peer);
      followed.add(peer);
      runWithOwner(owner, () => createEffect(() => tellLink(peer)));
    };
    createEffect(() => link.toViews({ kind: "blocked", why: blocked() }));
    createEffect(() => link.toViews({ kind: "relations", relations: relations() }));
    const stop = link.serveViews(mainCalls, (message) => {
      if (message.kind === "looking") {
        if (message.peer) viewers.set(message.window, { peer: message.peer, focused: message.focused });
        else viewers.delete(message.window);
        // Like coming back to this window: messages waiting on the user server come in now.
        if (message.focused) void checkInbox();
        return;
      }
      link.toViews({ kind: "list", conversations: plain(state.conversations) });
      link.toViews({ kind: "blocked", why: blocked() });
      link.toViews({ kind: "relations", relations: relations() });
      if (!message.peer || !conversation(message.peer)) return;
      // Loaded here too, so a message sent from the view window updates this window's copy as it goes.
      void loadMessages(message.peer);
      follow(message.peer);
    });
    return () => {
      stop();
      dispose();
    };
  });
}

// View window: shows the conversation list as the main window keeps it, the stored messages of `peer` and what the
// main window tells about them. Every view window follows, for the friends in member menus.
export function followMessages(peer?: string): void {
  const signed = account();
  if (!isPopout() || !signed) return;
  shownPeer = peer;
  setState("conversations", readJson<Conversation[]>(listKey(signed.id), []));
  const link = windowLinkFor(signed.id);
  link.followMain(fromMain);
  if (!peer) {
    greetMain = () => link.toMain({ kind: "hello" });
    return greetMain();
  }
  const windowId = viewWindowId();
  const report = (focused: boolean) => link.toMain({ kind: "looking", window: windowId, peer, focused });
  greetMain = () => {
    link.toMain({ kind: "hello", peer });
    report(document.hasFocus());
  };
  window.addEventListener("focus", () => report(true));
  window.addEventListener("blur", () => report(false));
  window.addEventListener("pagehide", () => link.toMain({ kind: "looking", window: windowId, peer: null, focused: false }));
  greetMain();
}

// The same id after a reload (a crashed renderer comes back reloaded), so the main window's entry for this window is
// replaced, never left behind.
function viewWindowId(): string {
  const key = "mw.viewWindow";
  try {
    const kept = sessionStorage.getItem(key);
    if (kept) return kept;
    const id = newId();
    sessionStorage.setItem(key, id);
    return id;
  } catch {
    return newId();
  }
}

function fromMain(message: ToViews) {
  switch (message.kind) {
    case "started":
      // A main window that started again knows nothing of this window yet.
      greetMain?.();
      break;
    case "list":
      setState("conversations", reconcile(message.conversations, { key: "id" }));
      break;
    case "message":
      takeMessage(message.message);
      break;
    case "forgotten":
      if (message.peer === shownPeer) closeWindow();
      else setState("messages", message.peer, undefined);
      break;
    case "link":
      setMirror("links", message.peer, { online: message.online, shown: message.shown });
      break;
    case "blocked":
      setBlocked(message.why);
      break;
    case "relations":
      takeRelations(message.relations);
      break;
    case "progress":
      setMirror("progress", message.hash, message.value);
      break;
    case "downloaded":
      // The main window stored it, where this window reads content too.
      markPresent(message.hash);
      break;
  }
}

// View window: the stored messages of a conversation, plus any the main window told about while they loaded.
async function loadStored(peer: string): Promise<void> {
  const signed = account();
  if (!signed || state.messages[peer] || arriving.has(peer)) return;
  arriving.set(peer, []);
  try {
    const stored = await dbGetRange<DmMessage>("messages", prefixRange(`${signed.id}:${peer}`));
    const early = arriving.get(peer) ?? [];
    arriving.delete(peer);
    setState("messages", peer, stored);
    early.forEach(takeMessage);
  } finally {
    // After a failed read nothing waits on it, and the next visit reads again.
    arriving.delete(peer);
  }
}

// View window: a message as the main window stored it, in place of the copy here (the same object, so its card
// stays), else added in time order.
function takeMessage(message: DmMessage) {
  const early = arriving.get(message.peer);
  if (early) return void early.push(message);
  const list = state.messages[message.peer];
  if (!list) return;
  if (list.some((m) => m.id === message.id)) setState("messages", message.peer, (m) => m.id === message.id, reconcile(message));
  else setState("messages", message.peer, produce((all) => {
    all!.push(message);
    all!.sort((a, b) => a.at - b.at);
  }));
}
