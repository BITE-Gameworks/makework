import { createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { until, owner, uploader, hostNodes, whole, chunk, partOf, attach } from "./hosting";

// The node pulls files in sequence from each uploader, in parallel across uploaders.
describe("two members uploading at once", () => {
  it("takes the second member's file while the first one's is still on its way", async () => {
    // The owner sends a chunk every 1.5 s: its file of 8 chunks takes about 12 s.
    const o = await owner(1_500);
    await o.api.plugin("nodes").call("set-storage", { stripe_mb: 0, copies: 1, parity: 0 });
    const [node] = await hostNodes(o, ["n1"]);
    const b = await uploader(o, "b");
    const big = await attach(o, randomBytes(8 * chunk + 123));
    expect(await until(async () => (await partOf(node.dir, big)) >= chunk, 60_000)).toBe(true);
    const other = await attach(b, randomBytes(300_000));
    expect(await until(() => whole(node.dir, other), 8_000)).toBe(true);
    expect(await whole(node.dir, big)).toBe(false);
    // And the first one still arrives whole.
    expect(await until(() => whole(node.dir, big), 60_000)).toBe(true);
    const bytes = await readFile(join(node.dir, "content", big));
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(big);
  }, 120_000);

  // One member's files stay one after the other: asked for together they would take turns every 5 s (`sliceMs`), each
  // turn a stop and a new request.
  it("takes one member's files one after the other", async () => {
    const o = await owner(1_500);
    await o.api.plugin("nodes").call("set-storage", { stripe_mb: 0, copies: 1, parity: 0 });
    const [node] = await hostNodes(o, ["n1"]);
    const wantsBefore = o.network.count(node.name, "a", "content-want");
    const first = await attach(o, randomBytes(4 * chunk + 1));
    const second = await attach(o, randomBytes(4 * chunk + 2));
    expect(await until(async () => (await whole(node.dir, first)) && (await whole(node.dir, second)), 60_000)).toBe(true);
    expect(o.network.count(node.name, "a", "content-want") - wantsBefore).toBe(2);
  }, 120_000);
});
