import { createHash, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ContentStreams, type DownloadResult } from "../../src/p2p/stream";
import { wait, until, owner, type Owner, hostNodes, member } from "./hosting";

// With nodes online members reach each other only through them, so a new upload goes uploader -> node -> members.
describe("nodes passing new uploads on to members", () => {
  // Posts a message with `count` images of `bytes` each (stored by the owner, or nowhere: `stored` false).
  async function post(o: Owner, count: number, size = 300_000, stored = true) {
    const { id } = await o.api.plugin("chat").call<{ id: number }>("post-message", { channel_id: 1, body: "pictures" });
    const hashes: string[] = [];
    for (let i = 0; i < count; i++) {
      const bytes = randomBytes(size);
      const hash = stored ? await o.store(bytes) : createHash("sha256").update(bytes).digest("hex");
      await o.api.plugin("chat").call("attach", { message_id: id, name: `${i}.png`, mime: "image/png", size, url: `mwc:${hash}` });
      hashes.push(hash);
    }
    await o.ledger.flush();
    return hashes;
  }

  // What a member asking `node` for `hash` hears, again after "busy" (1 s apart), until something else.
  async function answers(streams: ContentStreams, node: string, hash: string, tries = 20) {
    const heard: DownloadResult[] = [];
    for (let i = 0; i < tries; i++) {
      const result = await streams.download(hash, node);
      heard.push(result);
      if (result !== "busy") break;
      await wait(1_000);
    }
    return heard;
  }

  // The node loads both images from the owner (its keep pass and on demand) while the member asks for them: asked for
  // two at once, the owner's answer to the second ended the first transfer, which stalled 30 s, and the member heard
  // "missing" ("Nobody online has it") meanwhile.
  it("passes several new images on, none answered missing", async () => {
    const o = await owner();
    const [node] = await hostNodes(o, ["n1"]);
    const hashes = await post(o, 3);
    const { streams } = await member(o.network, node.name);
    const heard = await Promise.all(hashes.map((hash) => answers(streams, node.name, hash)));
    for (const results of heard) expect(results.at(-1)).toBe("done");
    expect(heard.flat()).not.toContain("missing");
  }, 120_000);

  it("answers busy, not missing, while it is still loading the file from its uploader", async () => {
    const o = await owner(9_000);
    const [node] = await hostNodes(o, ["n1"]);
    const [hash] = await post(o, 1);
    const { streams } = await member(o.network, node.name);
    const heard = await answers(streams, node.name, hash);
    expect(heard[0]).toBe("busy");
    expect(heard.at(-1)).toBe("done");
  }, 120_000);

  // Nodes ask each other for a file they don't have, each waiting on the other: that is no file on its way.
  it("answers missing for a file nobody online has, though its nodes ask each other", async () => {
    const o = await owner();
    const nodes = await hostNodes(o, ["n1", "n2"]);
    await until(() => o.network.linked("n1", "n2"), 10_000);
    const [hash] = await post(o, 1, 1_000, false);
    const { streams } = await member(o.network, nodes[0].name);
    const started = Date.now();
    expect(await answers(streams, nodes[0].name, hash, 3)).toEqual(["missing"]);
    expect(Date.now() - started).toBeLessThan(10_000);
  }, 120_000);
});
