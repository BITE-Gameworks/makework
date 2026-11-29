// Messages to send later, for chat and private messages alike. Each kind of place registers how its messages go
// out (`registerScheduler`): private messages wait on the user server, which delivers them at their time; chat
// messages wait here and are posted from this device once due, or when the app next runs.
import { createRoot, createEffect, createSignal, on } from "solid-js";
import { account } from "../core/account";
import { isPopout } from "../core/popout";
import { base64url } from "../core/identity";
import { readJson, writeJson } from "../core/storage";

export interface ScheduledMessage {
  id: string;
  // The composer's place ("dm:<peer>", "<workspace>:<channel>:<thread>"), where it is listed.
  place: string;
  kind: string;
  at: number;
  // Markdown as typed.
  text: string;
  // What the kind needs to send it (a peer, a channel), as plain values.
  target: Record<string, string | number | boolean | null>;
  // Why it couldn't go when it was due; it is tried again until sent or cancelled.
  error?: string;
}

export interface Scheduler {
  // Hands the message to whatever holds it until its time (a server), if anything does.
  schedule?(message: ScheduledMessage): Promise<void>;
  // Its time came: resolves true once it went, false to try again later (the workspace isn't connected).
  due(message: ScheduledMessage): Promise<boolean>;
  // Takes it back from whatever holds it; fails when it was sent already.
  cancel?(message: ScheduledMessage): Promise<void>;
  // Sends it before its time; like `due` when not given.
  sendNow?(message: ScheduledMessage): Promise<boolean>;
}

const retryMs = 30_000;
const longestWaitMs = 60_000;
const schedulers = new Map<string, Scheduler>();
// When a due message that didn't go is tried next, for this session.
const retryAt = new Map<string, number>();
const [list, setList] = createSignal<ScheduledMessage[]>([]);
let storageKey = "";
let timer: ReturnType<typeof setTimeout> | undefined;
let running = false;

export const scheduledIn = (place: string) => list().filter((m) => m.place === place).sort((a, b) => a.at - b.at);

export function registerScheduler(kind: string, scheduler: Scheduler): void {
  schedulers.set(kind, scheduler);
  plan();
}

const schedulerOf = (kind: string) => {
  const found = schedulers.get(kind);
  if (!found) throw new Error("Scheduled messages can't be sent from here.");
  return found;
};

function save(next: ScheduledMessage[]) {
  setList(next);
  if (storageKey) writeJson(storageKey, next);
  plan();
}

export async function scheduleMessage(message: Omit<ScheduledMessage, "id"> & { id?: string }): Promise<void> {
  if (!storageKey) throw new Error("Sign in to schedule messages.");
  if (message.at <= Date.now()) throw new Error("Pick a time in the future.");
  const entry: ScheduledMessage = { ...message, id: message.id ?? base64url(crypto.getRandomValues(new Uint8Array(16))) };
  await schedulerOf(entry.kind).schedule?.(entry);
  save([...list().filter((m) => m.id !== entry.id), entry]);
}

// Takes it back; its text is returned, e.g. to edit it in the message box.
export async function cancelScheduled(id: string): Promise<string> {
  const message = list().find((m) => m.id === id);
  if (!message) return "";
  await schedulerOf(message.kind).cancel?.(message);
  save(list().filter((m) => m.id !== id));
  return message.text;
}

// Sends it now instead of at its time.
export async function sendScheduledNow(id: string): Promise<void> {
  const message = list().find((m) => m.id === id);
  if (!message) return;
  const scheduler = schedulerOf(message.kind);
  const now = { ...message, at: Date.now() };
  const sent = await (scheduler.sendNow ? scheduler.sendNow(now) : scheduler.due(now));
  if (sent) save(list().filter((m) => m.id !== id));
  else save(list().map((m) => (m.id === id ? { ...now, error: "Not sent yet: it goes as soon as it can." } : m)));
}

// Only the main window sends, so a message isn't sent once per open window.
function plan() {
  clearTimeout(timer);
  if (isPopout() || !storageKey) return;
  const next = Math.min(...list().filter((m) => schedulers.has(m.kind)).map((m) => Math.max(m.at, retryAt.get(m.id) ?? 0)));
  if (!Number.isFinite(next)) return;
  timer = setTimeout(() => void sendDue(), Math.min(longestWaitMs, Math.max(0, next - Date.now())));
}

async function sendDue() {
  if (running) return;
  running = true;
  try {
    const now = Date.now();
    for (const message of list().filter((m) => Math.max(m.at, retryAt.get(m.id) ?? 0) <= now && schedulers.has(m.kind))) {
      let sent = false;
      let error: string | undefined;
      try {
        sent = await schedulerOf(message.kind).due(message);
      } catch (e) {
        error = e instanceof Error ? e.message : String(e);
      }
      if (sent) {
        retryAt.delete(message.id);
        save(list().filter((m) => m.id !== message.id));
        continue;
      }
      retryAt.set(message.id, Date.now() + retryMs);
      if (error !== message.error) save(list().map((m) => (m.id === message.id ? { ...m, error } : m)));
    }
  } finally {
    running = false;
    plan();
  }
}

// Kept per account on this device; other windows follow changes made in the main one.
createRoot(() => {
  createEffect(on(() => account()?.id, (id) => {
    storageKey = id ? `mw.scheduled.${id}` : "";
    setList(storageKey ? readJson<ScheduledMessage[]>(storageKey, []) : []);
    plan();
  }));
});
if (typeof window !== "undefined") {
  window.addEventListener("storage", (e) => {
    if (!e.key || e.key !== storageKey) return;
    setList(readJson<ScheduledMessage[]>(storageKey, []));
    plan();
  });
  window.addEventListener("online", () => plan());
}
