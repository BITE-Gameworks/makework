import { createHash, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { NodeLink } from "../../src/p2p/nodes";
import { closers, until, owner, hostNodes, whole } from "./hosting";

// Nodes exchange `node-have` with each other. Members ask about specific files with `node-holds`.
describe("members asking a node what it holds", () => {
  it("answers which of the files asked about it holds, and the member's hosting view follows", async () => {
    const o = await owner();
    await o.api.plugin("nodes").call("set-storage", { stripe_mb: 0, copies: 1, parity: 0 });
    const link = new NodeLink(o.workspaceId, o.ledger, o.sync);
    closers.push(() => link.close());
    const [node] = await hostNodes(o, ["n1"]);
    const held = await o.store(randomBytes(1_000));
    const nowhere = createHash("sha256").update(randomBytes(1_000)).digest("hex");
    const { id } = await o.api.plugin("chat").call<{ id: number }>("post-message", { channel_id: 1, body: "two" });
    for (const [i, hash] of [held, nowhere].entries())
      await o.api.plugin("chat").call("attach", { message_id: id, name: `${i}.bin`, mime: "application/octet-stream", size: 1_000, url: `mwc:${hash}` });
    await o.ledger.flush();
    expect(await until(() => whole(node.dir, held), 30_000)).toBe(true);
    expect(await until(() => link.onlineNodes().size > 0, 30_000)).toBe(true);

    const status = (hash: string) => link.contentHosting(hash, 1_000)?.nodes[0]?.status;
    // Nothing said yet: unknown, not missing.
    expect(status(nowhere)).toBe("unknown");
    expect([...(await link.askHoldings([held, nowhere]))]).toEqual([held]);
    expect(status(held)).toBe("holds");
    expect(status(nowhere)).toBe("missing");
  }, 120_000);
});
