// What the app's other windows are uploading and sending, so a card shows a transfer's progress whichever window runs
// it (decision 0042). Each window is an app of its own (decision 0009) and runs the transfers started in it; every
// window tells the others its own over a BroadcastChannel, and reads theirs from here.
//
// A window sends its whole state on each change (at most every `publishEveryMs`) and again every `heartbeatMs` while it
// has any, so a window that vanished without a word (a crashed page) is dropped after `staleMs`. One-off events (a
// delivery, a cancel) go out at once, after any state still waiting to go, so they never arrive before it.
// Everything sent is structured-cloned: plain objects, never store proxies or files.
import { createStore, reconcile } from "solid-js/store";
import type { Finished } from "./content";

export const publishEveryMs = 250;
export const heartbeatMs = 5_000;
export const staleMs = 15_000;

// A file being copied into the content store (core/uploads.ts).
export interface SharedUpload {
  id: string;
  place: string;
  name: string;
  size: number;
  progress: number;
}

// Content going out, by hash: how far the running send got, whether it goes to a node, and how far a node got taking
// in a new upload (kept while its pull pauses), each 0 to 1.
export interface SharedSend {
  sending?: number;
  toNode?: boolean;
  reached?: number;
}

export interface WindowTransfers {
  uploads: SharedUpload[];
  // Workspace id -> hash -> its send.
  sends: Record<string, Record<string, SharedSend>>;
}

export type TransferEvent =
  // A new upload is on its way to the nodes, or a node now has all of it.
  | { kind: "expected" | "delivered"; workspaceId: string; hash: string }
  // The list of uploads held back from the nodes changed (stored for every window, p2p/content.ts).
  | { kind: "held"; workspaceId: string }
  | { kind: "finished"; hash: string; finished: Finished }
  // Asks the window that runs it to cancel it.
  | { kind: "cancelUpload"; id: string }
  | { kind: "cancelSend"; workspaceId: string; hash: string };

type Message =
  | { from: string; hello: true }
  | { from: string; gone: true }
  | { from: string; state: WindowTransfers }
  | { from: string; event: TransferEvent };

export interface TransferShare {
  readonly windowId: string;
  setUploads(uploads: SharedUpload[]): void;
  setSends(workspaceId: string, sends: Record<string, SharedSend>): void;
  // Reactive.
  otherUploads(place: string): SharedUpload[];
  // The furthest any other window got, reactive.
  otherSend(workspaceId: string, hash: string): SharedSend | undefined;
  announce(event: TransferEvent): void;
  // Returns its unsubscribe.
  onEvent(handler: (event: TransferEvent) => void): () => void;
  // Tells the other windows this one is leaving (the page is being unloaded).
  leave(): void;
  close(): void;
}

const randomId = () => Array.from(crypto.getRandomValues(new Uint32Array(2)), (n) => n.toString(36)).join("");

// The further of two progress values, either of which may be unknown.
export const furthest = (a: number | undefined, b: number | undefined) =>
  (a === undefined ? b : b === undefined ? a : Math.max(a, b));

export function createTransferShare(name: string | null): TransferShare {
  const windowId = randomId();
  const channel = name === null ? null : new BroadcastChannel(name);
  const handlers = new Set<(event: TransferEvent) => void>();
  const mine: WindowTransfers = { uploads: [], sends: {} };
  const [others, setOthers] = createStore<Record<string, WindowTransfers | undefined>>({});
  const heard = new Map<string, number>();
  let lastPublished = 0;
  let publishTimer: ReturnType<typeof setTimeout> | undefined;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let sweeper: ReturnType<typeof setInterval> | undefined;

  const post = (message: Message) => channel?.postMessage(message);
  const isEmpty = (state: WindowTransfers) => !state.uploads.length && !Object.keys(state.sends).length;

  const publish = () => {
    clearTimeout(publishTimer);
    publishTimer = undefined;
    lastPublished = Date.now();
    post({ from: windowId, state: mine });
    if (isEmpty(mine)) {
      clearInterval(heartbeat);
      heartbeat = undefined;
    } else {
      heartbeat ??= setInterval(() => post({ from: windowId, state: mine }), heartbeatMs);
    }
  };

  // At once when the last state went out long enough ago, else once that time is up.
  const publishSoon = () => {
    if (!channel || publishTimer) return;
    const wait = lastPublished + publishEveryMs - Date.now();
    if (wait <= 0) publish();
    else publishTimer = setTimeout(publish, wait);
  };

  const forget = (from: string) => {
    heard.delete(from);
    setOthers(from, undefined);
    if (!heard.size) {
      clearInterval(sweeper);
      sweeper = undefined;
    }
  };

  const sweep = () => {
    const now = Date.now();
    for (const [from, at] of heard) if (now - at > staleMs) forget(from);
  };

  const receive = (message: Message) => {
    if (!message || typeof message.from !== "string" || message.from === windowId) return;
    if ("hello" in message) {
      if (!isEmpty(mine)) publish();
    } else if ("gone" in message) {
      forget(message.from);
    } else if ("state" in message) {
      if (isEmpty(message.state)) return forget(message.from);
      heard.set(message.from, Date.now());
      setOthers(message.from, reconcile(message.state));
      sweeper ??= setInterval(sweep, heartbeatMs);
    } else if ("event" in message) {
      for (const handler of handlers) handler(message.event);
    }
  };

  const onMessage = (e: MessageEvent<Message>) => receive(e.data);
  channel?.addEventListener("message", onMessage);
  post({ from: windowId, hello: true });

  return {
    windowId,
    setUploads: (uploads) => {
      mine.uploads = uploads;
      publishSoon();
    },
    setSends: (workspaceId, sends) => {
      if (Object.keys(sends).length) mine.sends[workspaceId] = sends;
      else if (mine.sends[workspaceId]) delete mine.sends[workspaceId];
      else return;
      publishSoon();
    },
    otherUploads: (place) => Object.values(others).flatMap((state) => state?.uploads.filter((u) => u.place === place) ?? []),
    otherSend: (workspaceId, hash) => {
      let found: SharedSend | undefined;
      for (const state of Object.values(others)) {
        const send = state?.sends[workspaceId]?.[hash];
        if (!send) continue;
        found = {
          sending: furthest(found?.sending, send.sending),
          toNode: !!found?.toNode || !!send.toNode,
          reached: furthest(found?.reached, send.reached),
        };
      }
      return found;
    },
    announce: (event) => {
      if (publishTimer) publish();
      post({ from: windowId, event });
    },
    onEvent: (handler) => {
      handlers.add(handler);
      return () => handlers.delete(handler);
    },
    leave: () => post({ from: windowId, gone: true }),
    close: () => {
      clearTimeout(publishTimer);
      clearInterval(heartbeat);
      clearInterval(sweeper);
      handlers.clear();
      channel?.removeEventListener("message", onMessage);
      channel?.close();
    },
  };
}

let shared: TransferShare | null = null;

// This window's share. Outside a page (tests, the headless node) it talks to nobody.
export function transferShare(): TransferShare {
  if (shared) return shared;
  const inPage = typeof window !== "undefined" && typeof BroadcastChannel !== "undefined";
  const share = createTransferShare(inPage ? "makework-transfers" : null);
  if (inPage) window.addEventListener("pagehide", () => share.leave());
  shared = share;
  return share;
}
