import { describe, expect, it } from "vitest";
import type { Room } from "trystero";
import { ApiClient } from "../../src/api/client";
import { createIdentity } from "../../src/core/identity";
import { MockTransport } from "../../src/mock/transport";
import { HostedServer } from "../../src/node/host";
import { fileContent } from "../../src/node/storage";
import { memoryCommits } from "../../src/p2p/commits";
import { Ledger, createLedgerBackend } from "../../src/p2p/ledger";
import { userNumberOf } from "../../src/p2p/log";
import { nodeRows } from "../../src/p2p/nodes";
import { localPlugins, plugins } from "../../src/p2p/plugins";
import { workspacePolicy } from "../../src/p2p/policy";
import { WorkspaceSync } from "../../src/p2p/sync";
import { closers, scratch, until, nameOf, owner, type Owner } from "./hosting";

describe("a node's own row", () => {
  // The workspace as another device of the owner sees it that only has the first commits, like one still catching up.
  async function behind(o: Owner, node: { id: string; publicKey: JsonWebKey }) {
    const signer = { ...o.signer, replica: crypto.randomUUID() };
    const ledger = new Ledger(o.workspaceId, signer, workspacePolicy, memoryCommits());
    const backend = createLedgerBackend(ledger, localPlugins);
    for (const plugin of plugins) backend.load(plugin);
    await ledger.load();
    await ledger.adopt(o.genesis);
    await new ApiClient(new MockTransport(backend)).plugin("nodes").call("add", {
      user_id: userNumberOf(node.id), key_x: node.publicKey.x!, key_y: node.publicKey.y!, page: "join",
    });
    await ledger.flush();
    return ledger;
  }

  async function open(o: Owner, identity: Awaited<ReturnType<typeof createIdentity>>) {
    const server = await HostedServer.open({ id: o.workspaceId, secret: "secret", replica: crypto.randomUUID() }, {
      identity: { id: identity.id, key: { x: identity.publicKey.x!, y: identity.publicKey.y! }, privateKey: identity.privateKey },
      commits: memoryCommits(), content: fileContent(await scratch()), senders: 8, healAfterMs: 60_000, self: "n1",
      joinRoom: (roomId, passive) => o.network.join("n1", nameOf(roomId), passive) as unknown as Room,
    }, () => ({ address: "192.0.2.7", url: "", place: null }));
    closers.push(() => server.close().catch(() => {}));
    return server;
  }

  it("is the one a member added, once that arrives after the node asked by itself", async () => {
    const o = await owner();
    const identity = await createIdentity(false);
    const added = await behind(o, identity);
    const server = await open(o, identity);
    expect(await until(() => nodeRows(o.ledger).length === 1)).toBe(true);
    expect(server.status()).toBe("pending");

    const sync = new WorkspaceSync(added, o.workspaceId, "secret", {
      self: "b", tabs: false, fallbackAfterMs: 60_000, joinRoom: (roomId, passive) => o.network.join("b", nameOf(roomId), passive) as unknown as Room,
    });
    closers.push(() => sync.close());
    expect(await until(() => nodeRows(o.ledger).length === 1 && nodeRows(o.ledger)[0].address === "192.0.2.7" && nodeRows(o.ledger)[0].status === "authorized")).toBe(true);
    expect(nodeRows(o.ledger)[0].page).toBe("join");
    expect(server.status()).toBe("authorized");
  }, 60_000);

  it("isn't added while the workspace's data is still on its way, however long the pauses", async () => {
    const o = await owner();
    const identity = await createIdentity(false);
    for (let i = 0; i < 450; i++) await o.api.plugin("chat").call("post-message", { channel_id: 1, body: `message ${i}` });
    await o.api.plugin("nodes").call("add", { user_id: userNumberOf(identity.id), key_x: identity.publicKey.x!, key_y: identity.publicKey.y!, page: "" });
    await o.ledger.flush();
    // Longer than a node waits for quiet.
    o.network.throttle("a", "n1", 3_500);
    const asked: string[] = [];
    o.ledger.subscribe(() => asked.push(nodeRows(o.ledger).map((row) => row.status).join()));
    await open(o, identity);
    expect(await until(() => nodeRows(o.ledger)[0]?.address === "192.0.2.7", 100_000)).toBe(true);
    expect(asked.every((statuses) => statuses === "authorized")).toBe(true);
  }, 120_000);
});
