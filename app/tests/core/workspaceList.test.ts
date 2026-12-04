import { beforeEach, describe, expect, it, vi } from "vitest";
import { claimedExplore, leftHere, listedEntry, mergedList, withEntry, type SavedServers } from "../../src/core/workspaceList";
import type { WorkspaceEntry } from "../../src/p2p/workspaces";

const entry = (id: string, more: Partial<WorkspaceEntry> = {}): WorkspaceEntry => ({ id, secret: `secret-${id}`, v: 3, generation: 0, recoverySecrets: [], ...more });
const list = (...entries: WorkspaceEntry[]): SavedServers => ({ v: 1, servers: entries.map((e) => listedEntry(e, undefined, 1)) });
const none = new Set<string>();
const noName = () => undefined;

beforeEach(() => {
  const stored = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
    removeItem: (key: string) => void stored.delete(key),
  });
});

describe("the account's workspace list", () => {
  it("adds the workspaces only this device has, except ones without a secret yet", () => {
    const next = mergedList(list(entry("a")), [entry("a"), entry("b"), entry("c", { secret: "" })], none, noName);
    expect(next?.servers.map((s) => s.id)).toEqual(["a", "b"]);
    expect(mergedList(next, [entry("a"), entry("b")], none, noName)).toBeNull();
  });

  it("marks a workspace left here as left when the list missed it", () => {
    const next = mergedList(list(entry("a"), entry("b")), [entry("b")], new Set(["a"]), noName);
    expect(next?.servers[0]).toMatchObject({ id: "a", secret: "", left: true });
    expect(next?.servers[1].left).toBeUndefined();
  });

  it("keeps a left workspace left while another device still has it", () => {
    const left = mergedList(list(entry("a")), [], new Set(["a"]), noName);
    expect(mergedList(left, [entry("a")], none, () => "A")).toBeNull();
  });

  it("never replaces a newer secret with an older one", () => {
    const newer = entry("a", { secret: "new", generation: 2 });
    expect(mergedList(list(newer), [entry("a")], none, noName)).toBeNull();
    expect(mergedList(list(entry("a")), [newer], none, noName)?.servers[0]).toMatchObject({ secret: "new", generation: 2 });
  });

  it("claims Explore once, and never for an account that had a workspace", () => {
    const claimed = claimedExplore(null)!;
    expect(claimed.explore).toBe(true);
    expect(claimedExplore(claimed)).toBeNull();
    expect(claimedExplore(mergedList(list(entry("a")), [], new Set(["a"]), noName))).toBeNull();
    expect(withEntry(claimed, listedEntry(entry("a"))).explore).toBe(true);
    expect(mergedList(claimed, [entry("a")], none, noName)?.explore).toBe(true);
  });

  it("remembers what was left per account", () => {
    leftHere.add("me", "a");
    expect([...leftHere.ids("me")]).toEqual(["a"]);
    expect(leftHere.ids("other").size).toBe(0);
    leftHere.remove("me", "a");
    expect(leftHere.ids("me").size).toBe(0);
  });
});
