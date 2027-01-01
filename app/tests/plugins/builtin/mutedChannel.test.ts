// A muted channel neither pings nor lights up, but counts mentions of you.
import { beforeEach, expect, it, vi } from "vitest";
import type { ApiClient } from "../../../src/api/client";
import * as members from "../../../src/core/members";
import * as notifier from "../../../src/core/notifier";
import { isUnread, mentionCount, toggleMuted } from "../../../src/core/sidebar";
import { watchMessages } from "../../../src/plugins/builtin/chat/mentions";
import * as sounds from "../../../src/theme/sounds";

let said = "";
let lastId = 0;
let hear: (event: object) => Promise<void>;
const api = { plugin: () => ({
  onEvent: (handler: typeof hear) => { hear = handler; },
  call: async () => ({ message: { id: lastId, channel_id: 5, author_id: 2, body: said, thread_id: null, created_at: new Date().toISOString(), attachments: [], reactions: [], buttons: [] } }),
}) } as unknown as ApiClient;
const say = (body: string) => { said = body; lastId++; return hear({ table: "chat_messages", change: "insert", ids: [lastId] }); };

beforeEach(() => {
  vi.spyOn(notifier, "isLooking").mockReturnValue(false);
  vi.spyOn(members, "myId").mockReturnValue(1);
  vi.spyOn(members, "member").mockImplementation((_w, id) => ({ id, username: `user${id}`, displayName: `User ${id}`, avatar: "" }) as never);
});

it("keeps a muted channel quiet", async () => {
  const notify = vi.spyOn(notifier, "notify").mockReturnValue(true);
  const play = vi.spyOn(sounds, "playSound").mockImplementation(() => {});
  watchMessages("w", api);
  toggleMuted("w", 5);
  await say("hello");
  expect(isUnread("w", 5)).toBe(false);
  await say("<@1> look");
  expect(mentionCount("w", 5)).toBe(1);
  expect(notify).not.toHaveBeenCalled();
  expect(play).not.toHaveBeenCalled();
  toggleMuted("w", 5);
  await say("<@1> look");
  expect(notify).toHaveBeenCalledOnce();
});
