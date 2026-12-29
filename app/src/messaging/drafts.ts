// Unsent text of the message boxes, kept per account on this device so it survives a restart. Each place has an entry
// of its own, so windows of the app writing in different places never overwrite each other's.
import { account } from "../core/account";
import { readJson, removeKey, writeJson } from "../core/storage";

const saveDelayMs = 300;

// This session's drafts, also those not written yet.
const drafts = new Map<string, string>();
const waiting = new Map<string, ReturnType<typeof setTimeout>>();

const keyOf = (place: string) => {
  const id = account()?.id;
  return id ? `mw.draft.${id}.${place}` : "";
};

function write(key: string) {
  clearTimeout(waiting.get(key));
  waiting.delete(key);
  const text = drafts.get(key);
  if (text) writeJson(key, text);
  else removeKey(key);
}

export function draftOf(place: string): string | undefined {
  const key = keyOf(place);
  if (!key) return undefined;
  if (!drafts.has(key)) {
    const stored = readJson<unknown>(key, "");
    drafts.set(key, typeof stored === "string" ? stored : "");
  }
  return drafts.get(key) || undefined;
}

export function setDraft(place: string, markdown: string): void {
  const key = keyOf(place);
  if (!key) return;
  drafts.set(key, markdown.trim() ? markdown : "");
  clearTimeout(waiting.get(key));
  waiting.set(key, setTimeout(() => write(key), saveDelayMs));
}

// At once: a sent message must not come back as a draft.
export function clearDraft(place: string): void {
  const key = keyOf(place);
  if (!key) return;
  drafts.set(key, "");
  write(key);
}

export function saveDrafts(): void {
  for (const key of [...waiting.keys()]) write(key);
}

if (typeof window !== "undefined") window.addEventListener("pagehide", saveDrafts);
