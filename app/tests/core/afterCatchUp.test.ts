import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { afterCatchUp } from "../../src/core/serverless";
import type { SyncProgress } from "../../src/p2p/sync";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const behind = (missing: number): SyncProgress => ({ kind: "behind", missing, total: 1_000, first: false });

async function waiting(progress: () => SyncProgress) {
  let done = false;
  void afterCatchUp({ progress }).then(() => (done = true));
  await vi.advanceTimersByTimeAsync(0);
  return () => done;
}

it("holds notifications until the workspace has caught up", async () => {
  let now = behind(900);
  const done = await waiting(() => now);
  for (let missing = 800; missing > 0; missing -= 100) {
    now = behind(missing);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(done()).toBe(false);
  }
  now = { kind: "current" };
  await vi.advanceTimersByTimeAsync(1_000);
  expect(done()).toBe(true);
});

it("lets them through when the catch-up is stuck, and at once when there is none", async () => {
  const stuck = await waiting(() => behind(900));
  await vi.advanceTimersByTimeAsync(20_000);
  expect(stuck()).toBe(false);
  await vi.advanceTimersByTimeAsync(12_000);
  expect(stuck()).toBe(true);
  expect((await waiting(() => ({ kind: "current" })))()).toBe(true);
});
