import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { fileContent } from "../../src/node/storage";
import { pieceCount, pieceKey, pieceSize } from "../../src/p2p/pieces";
import { until, setup, whole, download } from "./hosting";

// Three nodes on the fake network keep a 9 MiB file in pieces (stripe_mb 1, the 20 GB minimum lowered for the test),
// with copies or with parity, take them from the owner as byte ranges, check them against the file's piece list, and
// serve the file to a member piece by piece; no node ever holds it whole.
describe("nodes keeping big files in pieces", () => {
  it("keeps each piece on `copies` nodes, taken as byte ranges, and serves the file piece by piece", async () => {
    const { network, nodes, hash, bytes } = await setup({ stripe_mb: 1, copies: 2, parity: 0 });
    for (const node of nodes) expect(await whole(node.dir, hash)).toBe(false);
    let pieces = 0;
    for (const node of nodes) pieces += ((await fileContent(node.dir).pieces()).get(hash) ?? []).length;
    expect(pieces).toBeGreaterThanOrEqual(pieceCount(bytes.byteLength) * 2);
    const got = await download(network, "n1", hash);
    expect(got && Buffer.from(got).equals(bytes)).toBe(true);
    for (const node of nodes) expect(await whole(node.dir, hash)).toBe(false);
  }, 120_000);

  it("knows what the other nodes keep, so no piece counts as short of its copies", async () => {
    const { nodes } = await setup({ stripe_mb: 1, copies: 2, parity: 0 });
    // Each node learns the others' pieces over `node-have`; NodeLink listened there first and the node's own handler
    // was never called (Trystero keeps the first action of a name), so every piece looked short (mesh-test s8/s9).
    expect(await until(async () => {
      for (const node of nodes) if ((await node.server.counts()).below > 0) return false;
      return true;
    }, 30_000)).toBe(true);
  }, 120_000);

  it("refuses damaged pieces from other nodes and still serves the right file", async () => {
    const { network, nodes, hash, bytes } = await setup({ stripe_mb: 1, copies: 2, parity: 0 });
    // Piece 0 damaged on both its holders: the node a member asks refuses both and takes it from the owner instead.
    const key = pieceKey(hash, 0);
    const holdersOf = nodes.filter((n) => n.server.keptPieces().has(key));
    expect(holdersOf).toHaveLength(2);
    for (const holder of holdersOf) await fileContent(holder.dir).writePiece(key, randomBytes(pieceSize));
    const server = nodes.find((n) => !holdersOf.includes(n))!;
    const got = await download(network, server.name, hash);
    expect(got && Buffer.from(got).equals(bytes)).toBe(true);
  }, 120_000);

  it("takes pieces through another node when it can't reach the uploader (another group's nodes)", async () => {
    const { network, nodes, hash, bytes } = await setup({ stripe_mb: 1, copies: 1, parity: 2 }, ["n2", "n3"]);
    expect(network.linked("a", "n2") || network.linked("a", "n3")).toBe(false);
    const got = await download(network, "n3", hash);
    expect(got && Buffer.from(got).equals(bytes)).toBe(true);
    for (const node of nodes) expect(await whole(node.dir, hash)).toBe(false);
  }, 120_000);

  it("with parity, rebuilds a piece whose node is gone", async () => {
    const { network, nodes, hash, bytes, sync, streams } = await setup({ stripe_mb: 1, copies: 1, parity: 2 });
    // The owner leaves (no whole copy anywhere), and so does the node keeping piece 0.
    streams.close();
    sync.close();
    const keeper = nodes.find((n) => n.server.keptPieces().has(`${hash}:0`))!;
    await keeper.server.close();
    const other = nodes.find((n) => n !== keeper && !n.server.keptPieces().has(`${hash}:0`))!;
    // No whole copy anywhere: only pieces, and piece 0 only by parity.
    for (const node of nodes) expect(await whole(node.dir, hash)).toBe(false);
    const got = await download(network, other.name, hash);
    expect(got && Buffer.from(got).equals(bytes)).toBe(true);
  }, 120_000);
});
