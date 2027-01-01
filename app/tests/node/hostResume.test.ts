import { createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { closers, wait, until, owner, hostNodes, whole, chunk, partOf } from "./hosting";

// The uploader stores its own copy first. The node pulls one chunk at a time after the post.
describe("a new upload whose uploader leaves", () => {
  // The owner posts a file of 3 chunks and a bit as a chat attachment, sending each chunk 1.5 s after the last (a slow
  // uplink), and leaves once the node has some of it.
  async function cutMidFile() {
    const o = await owner(1_500);
    // Kept whole, as every file under 20 GB is in real use (this file lowers the split size to 1 MiB).
    await o.api.plugin("nodes").call("set-storage", { stripe_mb: 0, copies: 1, parity: 0 });
    const [node] = await hostNodes(o, ["n1"], [], 3_000);
    const bytes = randomBytes(3 * chunk + 123);
    const hash = await o.store(bytes);
    const { id } = await o.api.plugin("chat").call<{ id: number }>("post-message", { channel_id: 1, body: "big" });
    await o.api.plugin("chat").call("attach", { message_id: id, name: "big.bin", mime: "application/octet-stream", size: bytes.byteLength, url: `mwc:${hash}` });
    await o.ledger.flush();
    expect(await until(async () => (await partOf(node.dir, hash)) >= chunk, 60_000)).toBe(true);
    o.network.unlink("a", node.name);
    const sentBefore = o.network.count("a", node.name, "content-part");
    // The node's transfer stops once it stalled (3 s here) and keeps what arrived.
    await wait(5_000);
    return { o, node, hash, sentBefore, part: await partOf(node.dir, hash) };
  }

  it("leaves an incomplete part and no file on the node when the uploader goes mid-file", async () => {
    const { node, hash, part } = await cutMidFile();
    expect(await whole(node.dir, hash)).toBe(false);
    expect(part).toBeGreaterThan(0);
    expect(part % chunk).toBe(0);
  }, 120_000);

  it("finishes from that part once the uploader is back", async () => {
    const { o, node, hash, sentBefore, part } = await cutMidFile();
    o.network.link("a", node.name);
    expect(await until(() => whole(node.dir, hash), 60_000)).toBe(true);
    const bytes = await readFile(join(node.dir, "content", hash));
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(hash);
    // Resumed: only the chunks after the part were sent again, not the whole file.
    const resent = o.network.count("a", node.name, "content-part") - sentBefore;
    expect(resent).toBe(Math.ceil((bytes.byteLength - part) / chunk));
  }, 120_000);

  // H5: every new commit put the node's keep pass off by 2 s, so while a batch was still being posted (a folder of
  // files, one commit each) the node fetched nothing, and less was on it when the uploader left (the first file came
  // 11.1 s after its post, 2 s after the last of ten posts 1 s apart, 2026-11-10).
  it("starts pulling the first file of a batch while the rest is still being posted", async () => {
    const o = await owner();
    await o.api.plugin("nodes").call("set-storage", { stripe_mb: 0, copies: 1, parity: 0 });
    const [node] = await hostNodes(o, ["n1"]);
    const hashes: string[] = [];
    let first = 0;
    let arrived = 0;
    const watch = setInterval(() => void (hashes[0] && !arrived && whole(node.dir, hashes[0]).then((has) => {
      if (has && !arrived) arrived = Date.now();
    })), 100);
    closers.push(() => clearInterval(watch));
    for (let i = 0; i < 10; i++) {
      const bytes = randomBytes(1_000);
      const hash = await o.store(bytes);
      const { id } = await o.api.plugin("chat").call<{ id: number }>("post-message", { channel_id: 1, body: `file ${i}` });
      await o.api.plugin("chat").call("attach", { message_id: id, name: `${i}.bin`, mime: "application/octet-stream", size: bytes.byteLength, url: `mwc:${hash}` });
      await o.ledger.flush();
      hashes.push(hash);
      first ||= Date.now();
      await wait(1_000);
    }
    expect(await until(() => arrived > 0, 30_000)).toBe(true);
    const afterFirstPost = arrived - first;
    console.log(`[diagnosis H5] first file on the node ${afterFirstPost} ms after it was posted (posts 1 s apart, 10 in all)`);
    expect(afterFirstPost).toBeLessThan(5_000);
  }, 120_000);
});
