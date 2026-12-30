import { createHash, randomBytes } from "node:crypto";
import { access, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, expect } from "vitest";
import type { Room } from "trystero";
import { ApiClient } from "../../src/api/client";
import { createIdentity } from "../../src/core/identity";
import { MockTransport } from "../../src/mock/transport";
import { HostedServer } from "../../src/node/host";
import { fileContent } from "../../src/node/storage";
import { memoryCommits } from "../../src/p2p/commits";
import { Ledger, createLedgerBackend } from "../../src/p2p/ledger";
import { nodeRows } from "../../src/p2p/nodes";
import { digestBytes, pieceCount, pieceSize, setMinStripeBytes } from "../../src/p2p/pieces";
import { localPlugins, plugins } from "../../src/p2p/plugins";
import { workspacePolicy } from "../../src/p2p/policy";
import { ContentStreams, type StreamStore } from "../../src/p2p/stream";
import { WorkspaceSync } from "../../src/p2p/sync";
import { Network } from "../p2p/fakeNetwork";

beforeAll(() => setMinStripeBytes(1024 * 1024));
afterAll(() => setMinStripeBytes(null));

const dirs: string[] = [];
export const closers: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});
export async function scratch() {
  const dir = await mkdtemp(join(tmpdir(), "mw-host-"));
  dirs.push(dir);
  return dir;
}
export const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
export async function until(check: () => boolean | Promise<boolean>, ms = 30_000) {
  for (const end = Date.now() + ms; Date.now() < end;) {
    if (await check()) return true;
    await wait(100);
  }
  return check();
}
export const nameOf = (roomId: string) => (roomId.endsWith(":members") ? "members" : roomId.includes(":call:") ? "call" : "hub");

// The owner ("a") of a new workspace on a fake network: its ledger, room, API and content store. `slowMs`: each chunk
// it sends is read that much later (a slow uplink). `auth`: peers prove who they are (p2p/sync.ts `peerAuth`), as in
// every workspace made since it exists.
export async function owner(slowMs = 0, auth = false) {
  const network = new Network();
  const identity = await createIdentity(false);
  const signer = { author: identity.id, key: { x: identity.publicKey.x!, y: identity.publicKey.y! }, privateKey: identity.privateKey, replica: crypto.randomUUID() };
  const { workspaceId, genesis } = await Ledger.createGenesis(signer);
  const ledger = new Ledger(workspaceId, signer, workspacePolicy, memoryCommits());
  const backend = createLedgerBackend(ledger, localPlugins);
  for (const plugin of plugins) backend.load(plugin);
  await ledger.load();
  await ledger.adopt(genesis);
  const sync = new WorkspaceSync(ledger, workspaceId, "secret", {
    self: "a", tabs: false, fallbackAfterMs: 60_000, joinRoom: (roomId, passive) => network.join("a", nameOf(roomId), passive) as unknown as Room,
    ...(auth && { peerAuth: { localAccess: "member" as const } }),
  });
  sync.setNodes({ known: () => true, isNode: (p) => p.startsWith("n") });
  const api = new ApiClient(new MockTransport(backend));
  const ownerStore = fileContent(await scratch());
  const served: StreamStore = slowMs === 0 ? ownerStore : {
    size: (hash) => ownerStore.size(hash),
    openWriter: (hash) => ownerStore.openWriter(hash),
    readRange: async (hash, start, end) => {
      await wait(slowMs);
      return ownerStore.readRange(hash, start, end);
    },
  };
  const streams = new ContentStreams(sync.room!, served);
  closers.push(() => streams.close(), () => sync.close());
  const store = async (data: Uint8Array) => {
    const name = createHash("sha256").update(data).digest("hex");
    const writer = await ownerStore.openWriter(name);
    await writer.append(new Uint8Array(data) as Uint8Array<ArrayBuffer>);
    await writer.finish(name);
    return name;
  };
  return { network, workspaceId, genesis, signer, ledger, backend, api, sync, streams, store };
}

export type Owner = Awaited<ReturnType<typeof owner>>;

// Another member of the owner's workspace on the same network, with its own ledger, content store and profile.
export async function uploader(o: Owner, name: string) {
  const identity = await createIdentity(false);
  const signer = { author: identity.id, key: { x: identity.publicKey.x!, y: identity.publicKey.y! }, privateKey: identity.privateKey, replica: crypto.randomUUID() };
  const ledger = new Ledger(o.workspaceId, signer, workspacePolicy, memoryCommits());
  const backend = createLedgerBackend(ledger, localPlugins);
  for (const plugin of plugins) backend.load(plugin);
  await ledger.load();
  const ready = ledger.ready();
  const sync = new WorkspaceSync(ledger, o.workspaceId, "secret", {
    self: name, tabs: false, fallbackAfterMs: 60_000, joinRoom: (roomId, passive) => o.network.join(name, nameOf(roomId), passive) as unknown as Room,
  });
  sync.setNodes({ known: () => true, isNode: (p) => p.startsWith("n") });
  const api = new ApiClient(new MockTransport(backend));
  const content = fileContent(await scratch());
  const streams = new ContentStreams(sync.room!, content);
  closers.push(() => streams.close(), () => sync.close());
  await ready;
  await api.plugin("members").call("set-profile", { username: name, display_name: name, color: "" });
  await ledger.flush();
  const store = async (data: Uint8Array) => {
    const hash = createHash("sha256").update(data).digest("hex");
    const writer = await content.openWriter(hash);
    await writer.append(new Uint8Array(data) as Uint8Array<ArrayBuffer>);
    await writer.finish(hash);
    return hash;
  };
  return { ledger, api, store };
}

// Nodes hosting the owner's workspace, authorized once they asked. `cutOff`: nodes the owner never connects to (like
// the nodes of another group, which members don't reach). `streamIdleMs`: how long their transfers may stall.
// `nodeTiming`: how often they ping each other and when one counts as silent.
export async function hostNodes(
  { network, workspaceId, ledger, api }: Owner, names: string[], cutOff: string[] = [], streamIdleMs?: number,
  nodeTiming?: { pingEveryMs: number; deadAfterMs: number },
) {
  const nodes: { name: string; server: HostedServer; dir: string }[] = [];
  for (const name of names) {
    const identity = await createIdentity(false);
    const dir = await scratch();
    const server = await HostedServer.open({ id: workspaceId, secret: "secret", replica: crypto.randomUUID() }, {
      identity: { id: identity.id, key: { x: identity.publicKey.x!, y: identity.publicKey.y! }, privateKey: identity.privateKey },
      commits: memoryCommits(), content: fileContent(dir), senders: 8, healAfterMs: 60_000, self: name, streamIdleMs, nodeTiming,
      joinRoom: (roomId, passive) => network.join(name, nameOf(roomId), passive) as unknown as Room,
    }, () => ({ address: "", url: "", place: null }));
    nodes.push({ name, server, dir });
    closers.push(() => server.close().catch(() => {}));
  }
  await wait(50);
  for (const name of cutOff) network.unlink("a", name);
  expect(await until(() => nodeRows(ledger).length === names.length, 40_000)).toBe(true);
  for (const row of nodeRows(ledger)) await api.plugin("nodes").call("decide", { user_id: row.user_id, status: "authorized" });
  await ledger.flush();
  return nodes;
}

export async function setup(storage: { stripe_mb: number; copies: number; parity: number }, cutOff: string[] = []) {
  const o = await owner();
  const { ledger, api, store } = o;

  // The owner uploads a 9 MiB file (three pieces) as a chat attachment, with its piece list.
  const bytes = randomBytes(9 * 1024 * 1024 + 123);
  const hash = createHash("sha256").update(bytes).digest("hex");
  await store(bytes);
  const list = new Uint8Array(pieceCount(bytes.byteLength) * digestBytes);
  for (let i = 0; i < pieceCount(bytes.byteLength); i++)
    list.set(createHash("sha256").update(bytes.subarray(i * pieceSize, (i + 1) * pieceSize)).digest(), i * digestBytes);
  const listHash = await store(list);
  await api.plugin("nodes").call("set-storage", storage);
  const { id } = await api.plugin("chat").call<{ id: number }>("post-message", { channel_id: 1, body: "big" });
  await api.plugin("chat").call("attach", { message_id: id, name: "big.bin", mime: "application/octet-stream", size: bytes.byteLength, url: `mwc:${hash}` });
  await api.plugin("nodes").call("add-pieces", { content: `mwc:${hash}`, manifest: `mwc:${listHash}` });
  await ledger.flush();

  const nodes = await hostNodes(o, ["n1", "n2", "n3"], cutOff);
  // Each node keeps its pieces (a node may have none: placement can give every piece to the other two).
  const kept = async () => {
    let any = false;
    for (const node of nodes) {
      const local = new Set((await fileContent(node.dir).pieces()).get(hash) ?? []);
      const duty = node.server.keptPieces();
      if (node.server.status() !== "authorized" || ![...duty].every((key) => local.has(key))) return false;
      any ||= duty.size > 0;
    }
    return any;
  };
  expect(await until(kept, 60_000)).toBe(true);
  return { network: o.network, nodes, hash, bytes, sync: o.sync, streams: o.streams };
}

// Whether a node's store has the whole file (it never should for a file kept in pieces).
export const whole = (dir: string, hash: string) => access(join(dir, "content", hash)).then(() => true, () => false);

// A member ("d") in the hub room, reaching `node`.
export async function member(network: Network, node: string) {
  const dir = await scratch();
  const room = network.join("d", "hub", false);
  const streams = new ContentStreams(room as unknown as Room, fileContent(dir), { idleMs: 20_000 });
  closers.push(() => streams.close(), () => room.leave());
  await until(() => network.linked("d", node), 5_000);
  return { streams, read: (hash: string) => readFile(join(dir, "content", hash)) };
}

// A member asks `node` for the whole file.
export async function download(network: Network, node: string, hash: string) {
  const { streams, read } = await member(network, node);
  for (let i = 0; i < 10; i++) {
    if ((await streams.download(hash, node)) === "done") return read(hash);
    await wait(1_000);
  }
  return null;
}

export const chunk = 4 * 1024 * 1024;
export const partOf = (dir: string, hash: string) => stat(join(dir, "parts", `${hash}.part`)).then((s) => s.size, () => 0);

export async function attach(who: { api: ApiClient; ledger: Ledger; store(data: Uint8Array): Promise<string> }, bytes: Uint8Array) {
  const hash = await who.store(bytes);
  const { id } = await who.api.plugin("chat").call<{ id: number }>("post-message", { channel_id: 1, body: "file" });
  await who.api.plugin("chat").call("attach", { message_id: id, name: "file.bin", mime: "application/octet-stream", size: bytes.byteLength, url: `mwc:${hash}` });
  await who.ledger.flush();
  return hash;
}
