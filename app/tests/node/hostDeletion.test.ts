import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { until, owner, hostNodes, whole } from "./hosting";

// A local deletion hides an entry for undo. A purge removes its row and releases unreferenced bytes.
describe("files deleted for good", () => {
  async function filesNode() {
    const o = await owner();
    await o.api.plugin("nodes").call("set-storage", { stripe_mb: 0, copies: 1, parity: 0 });
    const [node] = await hostNodes(o, ["n1"]);
    const files = o.api.plugin("files");
    const add = async (name: string, bytes: Uint8Array, parent: number | null = null) => {
      const hash = await o.store(bytes);
      const { id } = await files.call<{ id: number }>("add-file", { channel_id: 1, parent_id: parent, name, mime: "application/octet-stream", size: bytes.byteLength, url: `mwc:${hash}` });
      await o.ledger.flush();
      return { id, hash };
    };
    const call = async (action: string, id: number) => {
      await files.call(action, { entry_id: id });
      await o.ledger.flush();
    };
    return { o, node, files, add, call, has: (hash: string) => whole(node.dir, hash) };
  }

  it("lets a file's bytes go within seconds, but not a hidden file's, nor bytes another entry points at", async () => {
    const { node, add, call, has } = await filesNode();
    const goneBytes = randomBytes(50_000);
    const gone = await add("gone.bin", goneBytes);
    const hidden = await add("hidden.bin", randomBytes(50_000));
    const sharedBytes = randomBytes(50_000);
    const shared = await add("shared.bin", sharedBytes);
    const copy = await add("copy.bin", sharedBytes);
    expect(await until(async () => (await has(gone.hash)) && (await has(hidden.hash)) && (await has(shared.hash)), 30_000)).toBe(true);

    await call("purge", gone.id);
    await call("remove", hidden.id);
    await call("purge", shared.id);
    expect(await until(async () => !(await has(gone.hash)), 15_000)).toBe(true);
    expect(node.server.wanted().has(hidden.hash)).toBe(false);
    expect(await has(hidden.hash)).toBe(true);
    expect(copy.hash).toBe(shared.hash);
    expect(await has(shared.hash)).toBe(true);

    // The same bytes uploaded again are taken again.
    const again = await add("gone again.bin", goneBytes);
    expect(again.hash).toBe(gone.hash);
    expect(await until(() => has(gone.hash), 30_000)).toBe(true);
  }, 120_000);

  it("stops keeping the files of a hidden folder, and lets a folder deleted for good go with everything in it", async () => {
    const { o, node, files, add, call, has } = await filesNode();
    const folder = async (name: string, parent: number | null = null) => {
      const { id } = await files.call<{ id: number }>("add-folder", { channel_id: 1, parent_id: parent, name });
      await o.ledger.flush();
      return id;
    };
    const hiddenFolder = await folder("hidden");
    const inHidden = await add("a.bin", randomBytes(50_000), await folder("sub", hiddenFolder));
    const goneFolder = await folder("gone");
    const inGone = await add("b.bin", randomBytes(50_000), await folder("sub", goneFolder));
    const kept = await add("kept.bin", randomBytes(50_000));
    expect(await until(async () => (await has(inHidden.hash)) && (await has(inGone.hash)) && (await has(kept.hash)), 30_000)).toBe(true);

    await call("remove", hiddenFolder);
    await call("purge", goneFolder);
    expect(await until(async () => !(await has(inGone.hash)), 15_000)).toBe(true);
    // Hidden: no longer the node's to keep (its cleanup takes it), and back once the folder is restored.
    expect(await until(() => !node.server.wanted().has(inHidden.hash), 5_000)).toBe(true);
    expect(node.server.wanted().has(kept.hash)).toBe(true);
    expect(await has(kept.hash)).toBe(true);
    await call("restore", hiddenFolder);
    expect(await until(() => node.server.wanted().has(inHidden.hash), 5_000)).toBe(true);
  }, 120_000);
});
