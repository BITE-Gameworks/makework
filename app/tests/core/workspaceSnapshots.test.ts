import { describe, expect, it, vi } from "vitest";
import { longestStall } from "../heartbeat";
import * as log from "../../src/p2p/log";
import { createIdentity } from "../../src/core/identity";
import { readWorkspaceArchive, type WorkspaceArchive } from "../../src/core/workspaceSnapshots";
import { Ledger, type Signer } from "../../src/p2p/ledger";
import { signCommit, type Commit } from "../../src/p2p/log";

async function history() {
  const identity = await createIdentity(false);
  const signer: Signer = {
    author: identity.id, key: { x: identity.publicKey.x!, y: identity.publicKey.y! },
    privateKey: identity.privateKey, replica: "archive-test",
  };
  const { workspaceId, genesis } = await Ledger.createGenesis(signer);
  const cutoff = await signCommit({
    server: workspaceId, author: signer.author, key: signer.key, replica: signer.replica, seq: 1, clock: 1,
    time: Date.now(), action: "test.change", ops: [],
  }, signer.privateKey);
  return { signer, workspaceId, commits: [genesis, cutoff], cutoff };
}

function archiveBlob(workspaceId: string, cutoffHash: string, commits: Commit[]): Blob {
  const value: WorkspaceArchive = { version: 1, workspaceId, cutoffHash, commits };
  return new Blob([JSON.stringify(value)]);
}

describe("workspace history archives", () => {
  it("validates the signed, ordered history and exact snapshot cutoff", async () => {
    const { workspaceId, commits, cutoff } = await history();

    await expect(readWorkspaceArchive(archiveBlob(workspaceId, cutoff.hash, commits), workspaceId, cutoff.hash, 2))
      .resolves.toEqual(commits);
  });

  it("reads a long exported history in slices before verifying its commits", async () => {
    const { workspaceId, commits, cutoff } = await history();
    for (let i = 2; i < 50_000; i++) {
      commits.push({
        ...cutoff, seq: i, clock: i, hash: String(i),
        ops: [{ ext: "chat", table: "chat_messages", kind: "insert", id: i, values: {
          channel_id: 1, body: 'A note with "quotes", brackets ] and braces },{ and a slash \\', author_id: 1,
          created_at: "2026-01-01T00:00:00Z", kind: "text", deleted: false, thread_id: null, edited_at: null,
        } }],
      });
    }
    const last = commits.at(-1)!.hash;
    const file = archiveBlob(workspaceId, last, commits);
    const verify = vi.spyOn(log, "verifyCommits").mockImplementation(async (raws) => raws as Commit[]);
    try {
      const stall = await longestStall(async () => {
        const read = await readWorkspaceArchive(file, workspaceId, last, commits.length);
        expect(read).toHaveLength(commits.length);
        expect(read.at(-1)).toEqual(commits.at(-1));
      });
      expect(stall).toBeLessThan(200);
    } finally {
      verify.mockRestore();
    }
  }, 10_000);

  it("rejects a mismatched cutoff, duplicate, out-of-order, or unrelated workspace history", async () => {
    const { workspaceId, commits, cutoff } = await history();
    const valid = archiveBlob(workspaceId, cutoff.hash, commits);

    await expect(readWorkspaceArchive(valid, workspaceId, cutoff.hash, 3)).rejects.toThrow(/doesn't match/);
    await expect(readWorkspaceArchive(valid, "another-workspace", cutoff.hash, 2)).rejects.toThrow(/doesn't match/);
    await expect(readWorkspaceArchive(archiveBlob(workspaceId, cutoff.hash, [...commits, commits[1]]), workspaceId, cutoff.hash, 2))
      .rejects.toThrow(/doesn't match|invalid or unrelated/);
    await expect(readWorkspaceArchive(archiveBlob(workspaceId, cutoff.hash, [commits[1], commits[0]]), workspaceId, cutoff.hash, 2))
      .rejects.toThrow(/invalid or unrelated/);
  });
});
