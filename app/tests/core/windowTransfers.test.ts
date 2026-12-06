// The app's windows tell each other their running transfers, so a card shows an upload's progress in every window.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTransferShare, heartbeatMs, staleMs, type TransferEvent, type TransferShare } from "../../src/core/windowTransfers";

const opened: TransferShare[] = [];
const share = (name: string) => {
  const made = createTransferShare(name);
  opened.push(made);
  return made;
};

afterEach(() => {
  opened.splice(0).forEach((s) => s.close());
  vi.useRealTimers();
});

const upload = (progress: number) => ({ id: "w1-1", place: "ws:3:", name: "big.bin", size: 100, progress });

describe("transfers shared between windows", () => {
  it("shows another window's upload and its progress until it ends", async () => {
    const main = share("test-uploads");
    const view = share("test-uploads");
    main.setUploads([upload(0)]);
    await vi.waitFor(() => expect(view.otherUploads("ws:3:")).toEqual([upload(0)]));
    expect(view.otherUploads("ws:4:")).toEqual([]);
    main.setUploads([upload(0.5)]);
    await vi.waitFor(() => expect(view.otherUploads("ws:3:")[0]?.progress).toBe(0.5));
    main.setUploads([]);
    await vi.waitFor(() => expect(view.otherUploads("ws:3:")).toEqual([]));
  });

  it("gives a window opened later what the others are running", async () => {
    const main = share("test-late");
    main.setUploads([upload(0.2)]);
    const view = share("test-late");
    await vi.waitFor(() => expect(view.otherUploads("ws:3:")).toEqual([upload(0.2)]));
  });

  it("forgets a window that leaves, and one that went silent", async () => {
    vi.useFakeTimers();
    const main = share("test-leave");
    const view = share("test-leave");
    main.setUploads([upload(0.2)]);
    await vi.waitFor(() => expect(view.otherUploads("ws:3:")).toHaveLength(1));
    // Its page unloads.
    main.leave();
    main.close();
    await vi.waitFor(() => expect(view.otherUploads("ws:3:")).toHaveLength(0));

    const crashed = share("test-leave");
    crashed.setUploads([upload(0.3)]);
    await vi.waitFor(() => expect(view.otherUploads("ws:3:")).toHaveLength(1));
    // Its heartbeat stops without a word.
    crashed.close();
    await vi.advanceTimersByTimeAsync(staleMs + heartbeatMs);
    expect(view.otherUploads("ws:3:")).toEqual([]);
  });

  it("takes the furthest send of every other window", async () => {
    const one = share("test-sends");
    const two = share("test-sends");
    const reader = share("test-sends");
    one.setSends("ws", { h: { sending: 0.3, toNode: false } });
    two.setSends("ws", { h: { reached: 0.6 } });
    await vi.waitFor(() => expect(reader.otherSend("ws", "h")).toEqual({ sending: 0.3, toNode: false, reached: 0.6 }));
    expect(reader.otherSend("other", "h")).toBeUndefined();
    two.setSends("ws", {});
    await vi.waitFor(() => expect(reader.otherSend("ws", "h")?.reached).toBeUndefined());
  });

  it("sends an event after the state waiting to go out, to the other windows only", async () => {
    const main = share("test-events");
    const view = share("test-events");
    const heard: TransferEvent[] = [];
    const seen: number[] = [];
    main.onEvent((event) => heard.push(event));
    view.onEvent(() => seen.push(view.otherUploads("ws:3:")[0]?.progress ?? -1));
    main.setUploads([upload(0.1)]);
    // Within the publish interval: waits, until the event takes it along first.
    main.setUploads([upload(0.9)]);
    main.announce({ kind: "cancelUpload", id: "w2-1" });
    await vi.waitFor(() => expect(seen).toEqual([0.9]));
    expect(heard).toEqual([]);
  });
});
