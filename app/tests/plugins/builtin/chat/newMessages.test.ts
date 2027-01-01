import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRoot, createSignal } from "solid-js";
import { createStore } from "solid-js/store";
import type { ApiClient } from "../../../../src/api/client";
import * as members from "../../../../src/core/members";
import * as notifier from "../../../../src/core/notifier";
import { noteRead, readPlace } from "../../../../src/core/readPlaces";
import { isUnread, markRead, mentionCount, toggleMuted } from "../../../../src/core/sidebar";
import type { ChatMessage } from "../../../../src/plugins/builtin/chat/data";
import { findMissed } from "../../../../src/plugins/builtin/chat/mentions";
import { createNewMessages } from "../../../../src/plugins/builtin/chat/newMessages";

const message = (id: number, authorId = 2) => ({ id, authorId, createdAt: new Date(id).toISOString() }) as ChatMessage;

describe("the New messages divider", () => {
  let focused = true;
  const listeners = new Map<string, Set<() => void>>();
  const focus = (now: boolean) => {
    focused = now;
    listeners.get(now ? "focus" : "blur")?.forEach((l) => l());
  };

  beforeEach(() => {
    focused = true;
    vi.stubGlobal("document", { hasFocus: () => focused });
    vi.stubGlobal("window", {
      addEventListener: (type: string, l: () => void) => void listeners.set(type, (listeners.get(type) ?? new Set()).add(l)),
      removeEventListener: (type: string, l: () => void) => void listeners.get(type)?.delete(l),
    });
  });
  afterEach(() => void vi.unstubAllGlobals());

  function view(channelId: number, first: ChatMessage[]) {
    const [state, setState] = createStore({ value: first, loaded: true });
    const [active, setActive] = createSignal(true);
    const start = createRoot(() => createNewMessages("w", channelId, state, active, () => 1));
    return { start, setActive, say: (...more: ChatMessage[]) => setState("value", (old) => [...old, ...more]) };
  }

  it("starts after what was read, at someone else's message, and notes them read", () => {
    noteRead("w", 1, 10);
    const { start } = view(1, [message(10), message(11, 1), message(12), message(13)]);
    expect(start()).toBe(12);
    expect(readPlace("w", 1)).toBe(13);
  });

  it("is not shown in a chat opened for the first time, nor for messages that come while looking", () => {
    const { start, say } = view(2, [message(10)]);
    expect(start()).toBeUndefined();
    say(message(Date.now() + 60_000));
    expect(start()).toBeUndefined();
  });

  it("stays while the window is left and comes back, and moves when more came meanwhile", () => {
    noteRead("w", 3, 10);
    const { start, say } = view(3, [message(10), message(11)]);
    focus(false);
    focus(true);
    expect(start()).toBe(11);
    focus(false);
    say(message(12));
    expect(readPlace("w", 3)).toBe(11);
    focus(true);
    expect(start()).toBe(12);
    expect(readPlace("w", 3)).toBe(12);
  });

  it("is gone when the channel is opened again with nothing new", () => {
    noteRead("w", 4, 10);
    const { start, setActive } = view(4, [message(10), message(11)]);
    expect(start()).toBe(11);
    setActive(false);
    setActive(true);
    expect(start()).toBeUndefined();
  });
});

describe("messages missed while the app was closed", () => {
  const row = (id: number, channel_id: number, author_id: number, body = "hi") => ({ id, channel_id, author_id, body, thread_id: null, kind: "message", created_at: new Date(id).toISOString() });

  it("marks channels read here before, counts mentions once, and leaves the rest", async () => {
    vi.spyOn(notifier, "isLooking").mockReturnValue(false);
    vi.spyOn(members, "myId").mockReturnValue(1);
    vi.spyOn(members, "member").mockImplementation((_w, id) => ({ id, username: `user${id}`, displayName: "", avatar: "" }) as never);
    for (const channel of [5, 6, 7]) noteRead("x", channel, 10);
    toggleMuted("x", 7);
    const rows = [row(11, 5, 2), row(12, 5, 2, "<@1> look"), row(13, 6, 2), row(14, 6, 1), row(15, 7, 2)];
    const api = { plugin: () => ({ call: async () => ({ rows }) }) } as unknown as ApiClient;
    await findMissed("x", api);
    await findMissed("x", api);
    expect([isUnread("x", 5), mentionCount("x", 5)]).toEqual([true, 1]);
    // The member answered there from another device.
    expect(isUnread("x", 6)).toBe(false);
    expect(isUnread("x", 7)).toBe(false);
    markRead("x", 5);
    expect(readPlace("x", 5)).toBe(12);
  });
});
