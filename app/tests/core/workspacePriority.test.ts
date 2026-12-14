import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/core/account", () => ({ account: () => ({ id: "acct" }) }));

import {
  checkInterval, choosePriority, chosenPriorities, newUse, noteSeen, priorityOf, setChosenPriorities, withOpening, workspacePriority,
} from "../../src/core/workspacePriority";

const minute = 60_000;
const day = 24 * 60 * minute;
const start = new Date(2026, 0, 5, 12).getTime();
const openedOn = (...days: number[]) => days.reduce((use, d) => withOpening(use, start + d * day), newUse(start));

describe("a workspace's automatic priority", () => {
  it("starts at normal and drops to low after two weeks without opening it", () => {
    expect(priorityOf(newUse(start), start)).toBe("normal");
    expect(priorityOf(newUse(start), start + 15 * day)).toBe("low");
  });

  it("is high when opened on most days, and fades", () => {
    const use = openedOn(0, 1, 3, 4, 6);
    expect(priorityOf(use, start + 6 * day)).toBe("high");
    expect(priorityOf(use, start + 12 * day)).toBe("normal");
    expect(priorityOf(use, start + 21 * day)).toBe("low");
  });

  it("counts a day once, however often it was opened", () => {
    let use = newUse(start);
    for (let i = 0; i < 20; i++) use = withOpening(use, start + i * minute);
    expect(priorityOf(use, start + 20 * minute)).toBe("normal");
  });

  it("checks at least hourly for some days after a mention", () => {
    const use = { ...newUse(start), mentionedAt: start };
    expect(checkInterval("low", use, start + day)).toBe(60 * minute);
    expect(checkInterval("high", use, start + day)).toBe(15 * minute);
    expect(checkInterval("low", use, start + 4 * day)).toBe(150 * minute);
  });
});

describe("a priority the member set", () => {
  beforeEach(() => setChosenPriorities({}));

  it("wins over the automatic one until it is taken back", () => {
    noteSeen("a");
    choosePriority("a", "low");
    expect(workspacePriority("a")).toBe("low");
    choosePriority("a", null);
    expect(workspacePriority("a")).toBe("normal");
    expect(chosenPriorities()).toEqual({});
  });

  it("skips what another version synced that it doesn't know", () => {
    setChosenPriorities({ a: "high", b: "urgent", c: 3 });
    expect(chosenPriorities()).toEqual({ a: "high" });
  });
});
