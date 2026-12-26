import { afterEach, describe, expect, it, vi } from "vitest";
import type { NodeHostStatus } from "../../../src/core/desktop";

// The AI Node the desktop app runs, on a computer whose keychain may be missing.
const keychain = vi.hoisted(() => ({ there: true, kept: new Map<string, string>() }));
const node = vi.hoisted(() => ({ token: "first", tell: (_status: unknown) => {}, host: vi.fn(async () => ({ running: false })) }));
vi.mock("../../../src/core/desktop", () => ({
  desktopError: (e: unknown) => e,
  desktop: {
    platform: "linux",
    secrets: {
      available: async () => keychain.there,
      get: async (key: string) => (keychain.there ? keychain.kept.get(key) ?? null : null),
      set: async (key: string, value: string) => {
        if (!keychain.there) throw new Error("This system has no keychain to keep it encrypted.");
        keychain.kept.set(key, value);
      },
      remove: async (key: string) => void keychain.kept.delete(key),
    },
    aiNode: {
      local: async () => ({ url: "http://localhost:41434", name: "desk", token: node.token }),
      host: node.host,
      onHostStatus: (tell: typeof node.tell) => { node.tell = tell; },
    },
  },
}));
import { keepHostedAiNode, pairAiNode } from "../../../src/core/ai/aiNode";
import { ownSources, removeOwnSource, setAiEnabled, setAiNodeLan, setHostsAiNode, sourceKey } from "../../../src/core/ai/settings";

const up = { running: true } as NodeHostStatus;
const key = async () => (ownSources()[0] ? await sourceKey(ownSources()[0].id) : undefined);

describe("the AI Node on this computer", () => {
  keepHostedAiNode();
  afterEach(async () => {
    for (const source of [...ownSources()]) await removeOwnSource(source.id);
    keychain.there = true;
    keychain.kept.clear();
    node.token = "first";
    vi.unstubAllGlobals();
  });

  it("only requests LAN access when opted in and hosting is enabled", () => {
    try {
      setAiEnabled(true);
      setHostsAiNode(true);
      expect(node.host).toHaveBeenLastCalledWith(true, undefined);
      setAiNodeLan(true);
      expect(node.host).toHaveBeenLastCalledWith(true, true);
      setAiEnabled(false);
      expect(node.host).toHaveBeenLastCalledWith(false, undefined);
    } finally {
      setHostsAiNode(false);
      setAiNodeLan(false);
      setAiEnabled(false);
    }
  });

  it("is usable without a keychain", async () => {
    keychain.there = false;
    node.tell(up);
    await vi.waitFor(async () => expect(await key()).toBe("first"));
  });

  it("gets its token again when the kept one is missing or old", async () => {
    node.tell(up);
    await vi.waitFor(async () => expect(await key()).toBe("first"));
    keychain.kept.clear();
    node.token = "second";
    node.tell(up);
    await vi.waitFor(async () => expect(await key()).toBe("second"));
    expect(ownSources()).toHaveLength(1);
    expect([...keychain.kept.values()]).toEqual(["second"]);
  });

  it("doesn't use up another AI Node's code when its token can't be kept", async () => {
    keychain.there = false;
    const fetched = vi.fn();
    vi.stubGlobal("fetch", fetched);
    await expect(pairAiNode("http://localhost:5", "code")).rejects.toThrow(/keychain/);
    expect(fetched).not.toHaveBeenCalled();
    expect(ownSources()).toHaveLength(0);
  });
});
