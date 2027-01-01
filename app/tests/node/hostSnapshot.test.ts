import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { Room } from "trystero";
import { ApiClient } from "../../src/api/client";
import { createIdentity } from "../../src/core/identity";
import { MockTransport } from "../../src/mock/transport";
import { HostedServer } from "../../src/node/host";
import { fileContent } from "../../src/node/storage";
import { memoryCommits } from "../../src/p2p/commits";
import { Ledger, createLedgerBackend, newRowId } from "../../src/p2p/ledger";
import { signCommit, userNumberOf, type SnapshotRef } from "../../src/p2p/log";
import { localPlugins, plugins } from "../../src/p2p/plugins";
import { workspacePolicy } from "../../src/p2p/policy";
import { ContentStreams } from "../../src/p2p/stream";
import { WorkspaceSync } from "../../src/p2p/sync";
import { Network } from "../p2p/fakeNetwork";
import { closers, scratch, until, nameOf, whole } from "./hosting";

describe("nodes and signed history snapshots", () => {
  // The snapshot's state was read through the app's content store, IndexedDB on a node: every batch with the snapshot
  // commit failed ("Commits not applied: indexedDB is not defined"), and the node never caught up.
  it("bootstrap from a snapshot fetched into their own store, and read it again after a restart", async () => {
    const network = new Network();
    const owner = await createIdentity(false);
    const signer = { author: owner.id, key: { x: owner.publicKey.x!, y: owner.publicKey.y! }, privateKey: owner.privateKey, replica: crypto.randomUUID() };
    const { workspaceId, genesis } = await Ledger.createGenesis(signer);
    const ledger = new Ledger(workspaceId, signer, workspacePolicy, memoryCommits());
    const backend = createLedgerBackend(ledger, localPlugins);
    for (const plugin of plugins) backend.load(plugin);
    await ledger.load();
    await ledger.adopt(genesis);
    const api = new ApiClient(new MockTransport(backend));
    await api.plugin("chat").call("post-message", { channel_id: 1, body: "before the snapshot" });
    await ledger.flush();

    // The owner's snapshot: the state as a file in the owner's store and a signed commit pointing at it. The history
    // before the cutoff is compacted away, so the node can only start from the snapshot.
    const state = await ledger.snapshotState();
    const ownerStore = fileContent(await scratch());
    const json = new TextEncoder().encode(JSON.stringify(state));
    const hash = createHash("sha256").update(json).digest("hex");
    const writer = await ownerStore.openWriter(hash);
    await writer.append(json as Uint8Array<ArrayBuffer>);
    await writer.finish(hash);
    const anchor = ledger.log().at(-1)!.commit;
    const ref: SnapshotRef = {
      version: 1, index: state.index, hash: state.hash, genesisHash: state.genesisHash,
      order: { clock: anchor.clock, author: anchor.author, replica: anchor.replica, seq: anchor.seq },
      vector: ledger.vector(), content: `mwc:${hash}`, archiveContent: `mwc:${"b".repeat(64)}`,
    };
    const snapshot = await signCommit({
      server: workspaceId, author: signer.author, key: signer.key, replica: crypto.randomUUID(), seq: 0,
      clock: anchor.clock + 1, time: Date.now(), action: "workspace.snapshot",
      ops: [{
        ext: "members", table: "members_snapshots", kind: "insert", id: newRowId(),
        values: {
          cutoff_index: ref.index, cutoff_hash: ref.hash, genesis_hash: ref.genesisHash, vector: JSON.stringify(ref.vector),
          content: ref.content, archive_content: ref.archiveContent ?? null,
          created_by: userNumberOf(signer.author), created_at: new Date().toISOString(),
        },
      }],
      snapshot: ref,
    }, signer.privateKey);
    await ledger.accept([snapshot], async () => state);
    expect(await ledger.compactSnapshot()).toBeGreaterThan(0);

    const sync = new WorkspaceSync(ledger, workspaceId, "secret", {
      self: "a", tabs: false, fallbackAfterMs: 60_000, joinRoom: (roomId, passive) => network.join("a", nameOf(roomId), passive) as unknown as Room,
    });
    sync.setNodes({ known: () => true, isNode: (p) => p.startsWith("n") });
    const streams = new ContentStreams(sync.room!, ownerStore);
    closers.push(() => streams.close(), () => sync.close());

    const identity = await createIdentity(false);
    const dir = await scratch();
    const commits = memoryCommits();
    const entry = { id: workspaceId, secret: "secret", replica: crypto.randomUUID() };
    const open = async (name: string) => {
      const server = await HostedServer.open(entry, {
        identity: { id: identity.id, key: { x: identity.publicKey.x!, y: identity.publicKey.y! }, privateKey: identity.privateKey },
        commits, content: fileContent(dir), senders: 8, healAfterMs: 60_000, self: name,
        joinRoom: (roomId, passive) => network.join(name, nameOf(roomId), passive) as unknown as Room,
      }, () => ({ address: "", url: "", place: null }));
      closers.push(() => server.close().catch(() => {}));
      return server;
    };
    const bodies = (server: HostedServer) => server.ledger.select("chat", "chat_messages", {}).map((row) => row.body);

    const node = await open("n1");
    expect(await until(() => bodies(node).includes("before the snapshot"), 30_000)).toBe(true);
    expect(await whole(dir, hash)).toBe(true);
    // Kept through cache pruning: the node's log starts at the snapshot.
    expect(node.held().has(hash)).toBe(true);
    await api.plugin("chat").call("post-message", { channel_id: 1, body: "after the snapshot" });
    expect(await until(() => bodies(node).includes("after the snapshot"), 30_000)).toBe(true);

    await node.close();
    const again = await open("n2");
    expect(bodies(again).sort()).toEqual(["after the snapshot", "before the snapshot"]);
  }, 120_000);
});
