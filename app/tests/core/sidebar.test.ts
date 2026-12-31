import { describe, expect, it } from "vitest";
import { hasUnread, isMutedChannel, isUnread, markRead, markUnread, mentionCount, serverMentions, toggleMuted } from "../../src/core/sidebar";

describe("unread and mentions", () => {
  it("counts mentions per channel and server, and clears them on read", () => {
    markUnread("s", 1, false);
    expect(isUnread("s", 1)).toBe(true);
    expect(mentionCount("s", 1)).toBe(0);
    markUnread("s", 1, true);
    markUnread("s", 1, true);
    markUnread("s", 2, true);
    expect(mentionCount("s", 1)).toBe(2);
    expect(serverMentions("s")).toBe(3);
    expect(serverMentions("other")).toBe(0);

    markRead("s", 1);
    expect(isUnread("s", 1)).toBe(false);
    expect(mentionCount("s", 1)).toBe(0);
    expect(serverMentions("s")).toBe(1);
    markRead("s", 2);
    expect(hasUnread("s")).toBe(false);
    expect(serverMentions("s")).toBe(0);
  });
});

it("muting a channel clears its unread mark, but keeps mentions of you", () => {
  markUnread("m", 1, false);
  markUnread("m", 2, true);
  toggleMuted("m", 1);
  toggleMuted("m", 2);
  expect(isUnread("m", 1)).toBe(false);
  expect(mentionCount("m", 2)).toBe(1);
  toggleMuted("m", 1);
  expect(isMutedChannel("m", 1)).toBe(false);
});
