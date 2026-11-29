import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/core/account", () => ({ account: () => ({ id: "acct" }) }));

const { cancelScheduled, registerScheduler, scheduleMessage, scheduledIn, sendScheduledNow } = await import("../../src/messaging/scheduled");

const place = "ws:1:";
const later = (ms: number) => ({ place, kind: "test", at: Date.now() + ms, text: "hello", target: { channelId: 1 } });

describe("scheduled messages", () => {
  const sent: string[] = [];
  let connected = true;
  beforeEach(() => {
    vi.useFakeTimers();
    sent.length = 0;
    connected = true;
    registerScheduler("test", {
      async due(m) {
        if (!connected) return false;
        sent.push(m.text);
        return true;
      },
    });
  });
  afterEach(async () => {
    for (const m of scheduledIn(place)) await cancelScheduled(m.id);
    vi.useRealTimers();
  });

  it("goes at its time and leaves the list", async () => {
    await scheduleMessage(later(5_000));
    expect(scheduledIn(place)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(sent).toEqual(["hello"]);
    expect(scheduledIn(place)).toEqual([]);
  });

  it("waits while it can't go and tries again later", async () => {
    connected = false;
    await scheduleMessage(later(1_000));
    await vi.advanceTimersByTimeAsync(2_000);
    expect(scheduledIn(place)).toHaveLength(1);
    connected = true;
    await vi.advanceTimersByTimeAsync(31_000);
    expect(sent).toEqual(["hello"]);
  });

  it("can be sent early, or taken back with its text", async () => {
    await scheduleMessage(later(60_000));
    await scheduleMessage({ ...later(90_000), text: "second" });
    await sendScheduledNow(scheduledIn(place)[0].id);
    expect(sent).toEqual(["hello"]);
    expect(await cancelScheduled(scheduledIn(place)[0].id)).toBe("second");
    expect(scheduledIn(place)).toEqual([]);
  });

  it("refuses a time that has passed", async () => {
    await expect(scheduleMessage(later(-1))).rejects.toThrow("Pick a time in the future.");
  });
});
