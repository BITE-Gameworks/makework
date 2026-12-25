import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ModelUse } from "../../src/ainode/modelUse";

const minute = 60_000;

describe("how long a model is unused", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("counts from its last request", () => {
    const use = new ModelUse();
    expect(use.unusedFor("a", 15 * minute)).toBe(true);
    use.used("a");
    vi.advanceTimersByTime(15 * minute);
    expect(use.unusedFor("a", 15 * minute)).toBe(false);
    vi.advanceTimersByTime(1);
    expect(use.unusedFor("a", 15 * minute)).toBe(true);
  });

  it("counts from the end of its last answer, however long that took", () => {
    const use = new ModelUse();
    const first = use.answering("a");
    const second = use.answering("a");
    vi.advanceTimersByTime(60 * minute);
    first();
    first();
    vi.advanceTimersByTime(60 * minute);
    expect(use.unusedFor("a", 15 * minute)).toBe(false);
    second();
    expect(use.unusedFor("a", 15 * minute)).toBe(false);
    vi.advanceTimersByTime(16 * minute);
    expect(use.unusedFor("a", 15 * minute)).toBe(true);
  });
});
