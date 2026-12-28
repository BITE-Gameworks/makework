import { beforeEach, afterEach, expect, it, vi } from "vitest";

let me = "acct";
vi.mock("../../src/core/account", () => ({ account: () => ({ id: me }) }));

const stored = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (key: string) => stored.get(key) ?? null,
  setItem: (key: string, value: string) => void stored.set(key, value),
  removeItem: (key: string) => void stored.delete(key),
});

// A fresh copy of the module knows only what was stored, like the app after a restart.
const restarted = async () => {
  vi.resetModules();
  return import("../../src/messaging/drafts");
};

beforeEach(() => {
  me = "acct";
  stored.clear();
  vi.useFakeTimers();
});
afterEach(() => void vi.useRealTimers());

it("keeps what was typed over a restart", async () => {
  const { setDraft } = await restarted();
  setDraft("ws:1:", "a long mess");
  setDraft("ws:1:", "a long message");
  expect(stored.size).toBe(0);
  vi.advanceTimersByTime(300);
  expect((await restarted()).draftOf("ws:1:")).toBe("a long message");
});

it("writes what is waiting when the page goes", async () => {
  const { saveDrafts, setDraft } = await restarted();
  setDraft("ws:1:", "just typed");
  saveDrafts();
  expect((await restarted()).draftOf("ws:1:")).toBe("just typed");
});

it("does not bring a sent message back", async () => {
  const { clearDraft, draftOf, setDraft } = await restarted();
  setDraft("ws:1:", "sent");
  vi.advanceTimersByTime(300);
  setDraft("ws:1:", "sent!");
  clearDraft("ws:1:");
  vi.advanceTimersByTime(300);
  expect(draftOf("ws:1:")).toBeUndefined();
  expect(stored.size).toBe(0);
});

it("keeps places and accounts apart", async () => {
  const { draftOf, saveDrafts, setDraft } = await restarted();
  setDraft("ws:1:", "one");
  setDraft("dm:peer", "two");
  saveDrafts();
  expect(draftOf("ws:1:")).toBe("one");
  expect(draftOf("dm:peer")).toBe("two");
  me = "other";
  expect(draftOf("ws:1:")).toBeUndefined();
});
