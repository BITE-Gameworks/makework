// Compacting a workspace's history: snapshots cut behind the newest commits, changes that arrive too late for them, and
// the archive's pieces.
import { describe, expect, it, vi } from "vitest";
import { ApiClient } from "../../src/api/client";
import { MockTransport } from "../../src/mock/transport";
import { createIdentity } from "../../src/core/identity";
import { longestStall } from "../heartbeat";
import { deleteCompacted, importHistory, keepCompacted } from "../../src/core/compaction";
import { createWorkspaceSnapshot, exportWorkspaceArchive, readWorkspaceArchive, recoverOmitted, snapshotLoader, type SnapshotContent } from "../../src/core/workspaceSnapshots";
import { memoryCommits } from "../../src/p2p/commits";
import { Ledger, createLedgerBackend, type Signer, type StoredCheckpoint } from "../../src/p2p/ledger";
import { compareCommits, signCommit, userNumberOf, type Commit } from "../../src/p2p/log";
import { workspacePolicy } from "../../src/p2p/policy";
import { channels } from "../../src/system/channels";
import { chat } from "../../src/system/chat";
import { roles } from "../../src/system/roles";
import { members } from "../../src/system/members";
import { tasks } from "../../src/system/tasks";
import { loadDeclared, registerDeclared, resolveDeclared, type DeclaredManifest } from "../../src/system/declared";
import type { ClientPlugin, PluginManifest } from "../../src/plugins/types";
import tasksManifest from "../../src/plugins/builtin/tasks/manifest.json";

async function signer(): Promise<Signer> {
  const identity = await createIdentity(false);
  return {
    author: identity.id, key: { x: identity.publicKey.x!, y: identity.publicKey.y! }, privateKey: identity.privateKey,
    replica: crypto.randomUUID(),
  };
}

// The content every device can reach.
function sharedContent() {
  const all = new Map<string, string>();
  const content: SnapshotContent = {
    text: async (ref) => {
      const text = all.get(ref.slice(4));
      if (text === undefined) throw new Error("not here");
      return text;
    },
    store: async (blob) => {
      const digest = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
      const hash = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
      const existed = all.has(hash);
      all.set(hash, await blob.text());
      return { hash, existed };
    },
  };
  return { all, content };
}

function durable() {
  let checkpoint: StoredCheckpoint | null = null;
  const commits = memoryCommits();
  return Object.assign(commits, {
    copies: true,
    load: async (id: string) => structuredClone(commits.all.get(id) ?? []).sort(compareCommits),
    add: async (id: string, added: Commit[]) => void commits.all.set(id, [...(commits.all.get(id) ?? []), ...structuredClone(added)]),
    loadCheckpoint: async () => structuredClone(checkpoint),
    saveCheckpoint: async (_id: string, value: StoredCheckpoint) => { checkpoint = structuredClone(value); },
    deleteCheckpoint: async () => { checkpoint = null; },
  });
}

async function open(workspaceId: string, who: Signer, content: Map<string, string> | null, store = durable()) {
  const loader = content ? snapshotLoader(() => ledger, async (hash) => content.get(hash) ?? null) : undefined;
  // Old commits are dropped from memory early, so replays have to read them back.
  const ledger: Ledger = new Ledger(workspaceId, who, workspacePolicy, store, loader, 300);
  const backend = createLedgerBackend(ledger);
  for (const plugin of [channels, members, roles, chat, tasks]) backend.load(plugin);
  await ledger.load((checkpoint) => registerDeclared(ledger, checkpoint));
  loadDeclared(ledger, backend);
  await ledger.settleSnapshots();
  const api = new ApiClient(new MockTransport(backend));
  const chatApi = api.plugin("chat");
  return {
    ledger, who, store, api,
    say: (body: string) => chatApi.call<{ id: number }>("post-message", { channel_id: 1, body }),
    edit: (id: number, body: string) => chatApi.call("edit-message", { message_id: id, body }),
    bodies: async () => (await chatApi.read("chat_messages")).map((m) => String(m.body)).sort(),
  };
}
type Device = Awaited<ReturnType<typeof open>>;

async function workspace() {
  const owner = await signer();
  const { workspaceId, genesis } = await Ledger.createGenesis(owner);
  const { all, content } = sharedContent();
  const a = await open(workspaceId, owner, all);
  await a.ledger.adopt(genesis);
  return { workspaceId, a, all, content };
}

async function send(from: Device, to: Device) {
  await from.ledger.flush();
  await to.ledger.accept(structuredClone(await from.ledger.missing(to.ledger.vector())));
}

async function sync(...devices: Device[]) {
  for (let round = 0; round < 2; round++) for (const from of devices) for (const to of devices) if (from !== to) await send(from, to);
}

// The tables, apart from the snapshots' own records.
async function tables(ledger: Ledger): Promise<string> {
  const state = await ledger.snapshotState();
  return JSON.stringify(state.tables.map(([key, rows]) => [key, rows.map(([id, row]) => [id, row.creator, Object.entries(row.values).sort()])]));
}

const lateReason = /The next compaction adds it/;

describe("compacting a workspace's history", () => {
  it("keeps the newest changes, and gives a new member the rest as a state", async () => {
    const { workspaceId, a, all, content } = await workspace();
    for (let i = 0; i < 30; i++) await a.say(`m${i}`);
    const snapshot = await createWorkspaceSnapshot(a.ledger, 10, content);
    expect(snapshot!.snapshot!.index).toBe(21);
    expect(a.ledger.sinceCompaction).toBe(11);
    expect(await createWorkspaceSnapshot(a.ledger, 20, content)).toBeNull();

    const b = await open(workspaceId, await signer(), all);
    const sent = await a.ledger.missing({});
    expect(sent).toHaveLength(12);
    await b.ledger.accept(sent);
    expect(await tables(b.ledger)).toBe(await tables(a.ledger));
    expect(await a.ledger.missing(b.ledger.vector())).toEqual([]);
    expect(b.ledger.log().every(({ rejected }) => rejected === null)).toBe(true);
  });

  it("waits with a change from before the cutoff on every device, and adds it in its place with the next compaction", async () => {
    const { workspaceId, a, all, content } = await workspace();
    const { id } = await a.say("first");
    const away = await open(workspaceId, a.who = { ...a.who, replica: crypto.randomUUID() }, all);
    await send(a, away);
    await away.edit(id, "edited while away");
    await away.say("late");
    for (let i = 0; i < 20; i++) await a.say(`m${i}`);
    const full = await open(workspaceId, await signer(), all);
    await send(a, full);
    await createWorkspaceSnapshot(a.ledger, 5, content);
    await a.ledger.compactSnapshot();
    const joined = await open(workspaceId, await signer(), all);
    await send(a, joined);
    await sync(a, full, joined, away);

    const devices = [a, full, joined, away];
    for (const device of devices) {
      expect(device.ledger.lateCommits()).toHaveLength(2);
      expect(device.ledger.log().filter(({ rejected }) => rejected && lateReason.test(rejected))).toHaveLength(2);
      expect(await device.bodies()).not.toContain("late");
      expect(await tables(device.ledger)).toBe(await tables(a.ledger));
    }

    expect(await createWorkspaceSnapshot(a.ledger, 5, content)).not.toBeNull();
    await sync(...devices);
    for (const device of devices) {
      expect(device.ledger.lateCommits()).toEqual([]);
      expect(await device.bodies()).toEqual(expect.arrayContaining(["late", "edited while away"]));
      expect(await tables(device.ledger)).toBe(await tables(a.ledger));
    }
    // The archive holds it too, and the device that deleted its history can read it all back.
    const { ref } = a.ledger.snapshotForBootstrap()!;
    const whole = await readWorkspaceArchive(await exportWorkspaceArchive(a.ledger, content.text), workspaceId, ref.hash, ref.index);
    const plain = await open(workspaceId, await signer(), null);
    await plain.ledger.accept([...whole, ...(await a.ledger.missing({})).filter((c) => !c.snapshot)]);
    expect(await plain.bodies()).toEqual(await a.bodies());
  });

  it("serializes a large archive and state in slices with the same JSON bytes", async () => {
    const { workspaceId, a } = await workspace();
    await a.say('Meeting notes for "Tokyo" 東京\n'.repeat(10));
    const cut = (await a.ledger.cut(0, async () => { throw new Error("No previous archive"); }))!;
    const message = cut.commits.at(-1)!;
    const rows = cut.state.tables.find(([table]) => table === "chat/chat_messages")![1];
    const [id, row] = rows[0];
    for (let i = 1; i < 40_000; i++) {
      const values = { ...row.values, body: `${row.values.body}${i}` };
      rows.push([id + i, { ...row, values }]);
      cut.commits.push({
        ...message, seq: message.seq + i, clock: message.clock + i, hash: `copy${i}`, sig: `copy${i}`,
        ops: [{ ...message.ops[0], id: id + i, values }],
      });
    }
    vi.spyOn(a.ledger, "cut").mockResolvedValue(cut);
    const saved: Blob[] = [];
    const stall = await longestStall(async () => {
      await expect(createWorkspaceSnapshot(a.ledger, 10_000, {
        text: async () => "",
        store: async (blob) => {
          saved.push(blob);
          if (saved.length === 2) throw new Error("Stop before signing");
          return { hash: "archive", existed: true };
        },
      })).rejects.toThrow("Stop before signing");
    });
    expect(stall).toBeLessThan(200);
    expect(await saved[0].text()).toBe(JSON.stringify({
      version: 2, workspaceId, cutoffHash: cut.state.hash, previous: null, start: null, commits: cut.commits,
    }));
    expect(await saved[1].text()).toBe(JSON.stringify(cut.state));
  }, 10_000);

  it("imports a large archive without blocking input", async () => {
    const { workspaceId, a, all, content } = await workspace();
    await a.say("first");
    await a.ledger.flush();
    const message = a.ledger.log().at(-1)!.commit;
    const retainedFrom = 5002;
    for (let start = 2; start < retainedFrom; start += 200) {
      const batch = await Promise.all(Array.from({ length: 200 }, (_, offset) => {
        const seq = start + offset;
        return signCommit({ ...message, seq, clock: message.clock + seq,
          ops: message.ops.map((op) => ({ ...op, id: op.id + seq })),
        }, a.who.privateKey);
      }));
      await a.store.add(workspaceId, batch);
    }
    // The retained changes stay in the store and need no signatures of their own.
    const tail = Array.from({ length: 10_000 }, (_, i) => ({
      ...message, seq: retainedFrom + i, clock: message.clock + retainedFrom + i, hash: `tail${i}`, sig: `tail${i}`,
      ops: message.ops.map((op) => ({ ...op, id: op.id + retainedFrom + i })),
    }));
    await a.store.add(workspaceId, tail);
    const { ledger } = await open(workspaceId, a.who, all, a.store);
    const ref = (await createWorkspaceSnapshot(ledger, 10_000, content))!.snapshot!;
    const file = await exportWorkspaceArchive(ledger, content.text);
    await ledger.compactSnapshot();
    const stall = await longestStall(async () => {
      const read = await readWorkspaceArchive(file, workspaceId, ref.hash, ref.index);
      await importHistory(ledger, read);
    });
    expect(ledger.commitCount).toBe(ref.index + tail.length + 1);
    expect(stall).toBeLessThan(200);
  }, 10_000);

  it("only rewrites the archive's pieces from the late change on", async () => {
    const { workspaceId, a, all, content } = await workspace();
    for (let i = 0; i < 20; i++) await a.say(`old${i}`);
    const first = (await createWorkspaceSnapshot(a.ledger, 0, content))!;
    const away = await open(workspaceId, { ...a.who, replica: crypto.randomUUID() }, all);
    await send(a, away);
    await away.say("late");
    for (let i = 0; i < 20; i++) await a.say(`new${i}`);
    await createWorkspaceSnapshot(a.ledger, 0, content);
    await a.ledger.compactSnapshot();
    await send(away, a);
    const fold = (await createWorkspaceSnapshot(a.ledger, 0, content))!;
    const piece = JSON.parse(await content.text(fold.snapshot!.archiveContent!));
    expect(piece.previous).toBe(first.snapshot!.archiveContent);
    expect(piece.commits.length).toBeLessThan(30);
    expect(await a.bodies()).toContain("late");
  });

  it("opens again from its checkpoint, from the state without one, and with changes waiting", async () => {
    const { workspaceId, a, all, content } = await workspace();
    const away = await open(workspaceId, { ...a.who, replica: crypto.randomUUID() }, all);
    await send(a, away);
    await away.say("late");
    for (let i = 0; i < 700; i++) await a.say(`m${i}`);
    await createWorkspaceSnapshot(a.ledger, 600, content);
    await send(away, a);
    await a.ledger.compactSnapshot();
    const expected = await tables(a.ledger);
    const again = await open(workspaceId, a.who, all, a.store);
    expect(again.ledger.lateCommits()).toHaveLength(1);
    expect(await tables(again.ledger)).toBe(expected);
    await a.store.deleteCheckpoint();
    const bare = await open(workspaceId, a.who, all, a.store);
    expect(await tables(bare.ledger)).toBe(expected);
    // A change that sorts right after the cutoff replays from the state.
    await bare.say("after opening");
    expect(await bare.bodies()).toContain("after opening");
  }, 30_000);

  it("refuses a state that isn't what the history gives, and one from a member who may not make it", async () => {
    const { workspaceId, a, all, content } = await workspace();
    for (let i = 0; i < 10; i++) await a.say(`m${i}`);
    const full = await open(workspaceId, await signer(), all);
    await send(a, full);
    const snapshot = (await createWorkspaceSnapshot(a.ledger, 3, content))!;
    const hash = snapshot.snapshot!.content.slice(4);
    const honest = all.get(hash)!;
    all.set(hash, honest.replace("\"m2\"", "\"forged\""));
    await send(a, full);
    expect(full.ledger.refusal(snapshot)).toMatch(/don't match the signed history/);
    expect(full.ledger.snapshotForBootstrap()).toBeNull();
    expect(await full.bodies()).toContain("m2");
  });

  it("gives a device's next change a new place after its own old ones are deleted", async () => {
    const { workspaceId, a, all, content } = await workspace();
    const b = await open(workspaceId, { ...a.who, replica: crypto.randomUUID() }, all);
    await send(a, b);
    for (let i = 0; i < 5; i++) await b.say(`b${i}`);
    await send(b, a);
    await a.say("newest");
    await createWorkspaceSnapshot(a.ledger, 0, content);
    await send(a, b);
    await b.ledger.compactSnapshot();
    const again = await open(workspaceId, b.who, all, b.store);
    await again.say("after");
    await send(again, a);
    expect(await a.bodies()).toContain("after");
  });

  it("gets changes back from the archive when another snapshot wins without them", async () => {
    const { workspaceId, a, all, content } = await workspace();
    const b = await open(workspaceId, { ...a.who, replica: crypto.randomUUID() }, all);
    await send(a, b);
    await a.say("only here");
    await createWorkspaceSnapshot(a.ledger, 0, content);
    await a.ledger.compactSnapshot();
    for (let i = 0; i < 10; i++) await b.say(`b${i}`);
    await createWorkspaceSnapshot(b.ledger, 0, content);
    await sync(a, b);
    expect(await a.bodies()).not.toContain("only here");
    for (const device of [a, b]) await recoverOmitted(device.ledger, content);
    // The other snapshot's own record waits with it.
    expect(a.ledger.lateCommits()).toHaveLength(2);
    await createWorkspaceSnapshot(a.ledger, 0, content);
    await sync(a, b);
    for (const device of [a, b]) expect(await device.bodies()).toContain("only here");
  });

  it("goes through the whole history once per snapshot, not once per change, when it looks for changes it lacks", async () => {
    const { a, content } = await workspace();
    for (let i = 0; i < 40; i++) await a.say(`m${i}`);
    const vector = vi.spyOn(a.ledger, "vector");
    await recoverOmitted(a.ledger, content);
    expect(vector).not.toHaveBeenCalled();
    await createWorkspaceSnapshot(a.ledger, 5, content);
    vector.mockClear();
    await recoverOmitted(a.ledger, content);
    expect(vector).toHaveBeenCalledTimes(1);
  });

  it("keeps the app responsive with a history of tens of thousands of changes", async () => {
    const { workspaceId, a, all, content } = await workspace();
    await a.say("first");
    await a.ledger.flush();
    const store = durable();
    const [genesis, ...stored] = await a.store.load(workspaceId);
    const message = stored.at(-1)!;
    // Stored changes aren't verified again when they load, so copies without a signature of their own do.
    const copies = Array.from({ length: 25_000 }, (_, i): Commit => ({
      ...message, seq: message.seq + 1 + i, clock: message.clock + 1 + i, hash: `copy${i}`, sig: `copy${i}`,
      ops: message.ops.map((op) => ({ ...op, id: op.id + 1 + i })),
    }));
    await store.add(workspaceId, [genesis, ...stored, ...copies]);
    const big = await open(workspaceId, a.who, all, store);
    expect(big.ledger.sinceCompaction).toBeGreaterThan(25_000);
    await createWorkspaceSnapshot(big.ledger, 5000, content);
    expect(big.ledger.snapshotForBootstrap()).not.toBeNull();

    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const asked = vi.fn(() => 1);
      const stop = keepCompacted(big.ledger, { isCaughtUp: () => true, peersWithData: asked }, { askHoldings: async () => new Set() });
      const started = performance.now();
      vi.advanceTimersByTime(5 * 60_000);
      await vi.waitFor(() => expect(asked).toHaveBeenCalled());
      await big.ledger.settleSnapshots();
      await recoverOmitted(big.ledger, content);
      expect(performance.now() - started).toBeLessThan(2000);
      stop();
    } finally {
      vi.useRealTimers();
    }
  }, 60_000);

  it("keeps the changes to archive whole while new ones arrive", async () => {
    const { a } = await workspace();
    for (let i = 0; i < 700; i++) await a.say(`m${i}`);
    const cut = (await a.ledger.cut(100, async () => { throw new Error("nothing came late"); }))!;
    for (let i = 0; i < 900; i++) await a.say(`meanwhile ${i}`);
    await a.ledger.flush();
    expect(cut.commits.filter((commit) => commit.server && commit.ops.length === 0)).toHaveLength(0);
  }, 30_000);

  it("doesn't take a snapshot from someone its own history doesn't allow to make one", async () => {
    const { workspaceId, a, all, content } = await workspace();
    await a.say("real");
    const device = await open(workspaceId, await signer(), all);
    await send(a, device);
    const forger = await signer();
    const ref = (await createWorkspaceSnapshot(a.ledger, 0, content))!.snapshot!;
    const state = JSON.parse(await content.text(ref.content)) as StoredCheckpoint;
    const vector = { ...ref.vector, missing: 3 };
    const author = userNumberOf(forger.author);
    const rows = (key: string) => (state.tables.find(([name]) => name === key) ?? state.tables[state.tables.push([key, []]) - 1])[1];
    rows("roles/roles_roles").push([91, { creator: author, values: { name: "x", color: null, permissions: "administrator", position: 1, everyone: false, guest: false } }]);
    rows("roles/roles_members").push([92, { creator: author, values: { role_id: 91, user_id: author } }]);
    state.index += 4;
    const forged = { ...ref, index: state.index, vector, content: `mwc:${(await content.store(new Blob([JSON.stringify(state)]))).hash}` };
    const commit = await signCommit({
      server: workspaceId, author: forger.author, key: forger.key, replica: forger.replica, seq: 0, clock: 1000, time: Date.now(),
      action: "workspace.snapshot", snapshot: forged, ops: [{
        ext: "members", table: "members_snapshots", kind: "insert", id: 5, values: {
          cutoff_index: forged.index, cutoff_hash: forged.hash, genesis_hash: forged.genesisHash, vector: JSON.stringify(vector),
          content: forged.content, archive_content: forged.archiveContent ?? null, created_by: author, created_at: new Date().toISOString(),
        },
      }],
    }, forger.privateKey);
    await device.ledger.accept([commit]);
    expect(device.ledger.snapshotForBootstrap()).toBeNull();
    expect(await device.bodies()).toEqual(["real"]);
  });

  it("deletes its old changes only when a node holds the whole archive", async () => {
    const { a, content } = await workspace();
    for (let i = 0; i < 10; i++) await a.say(`m${i}`);
    const snapshot = (await createWorkspaceSnapshot(a.ledger, 3, content))!;
    const now = Date.now;
    const node = (held: string[]) => ({ askHoldings: async () => new Set(held) });
    const [state, archive] = [snapshot.snapshot!.content.slice(4), snapshot.snapshot!.archiveContent!.slice(4)];
    expect(await deleteCompacted(a.ledger, node([state, archive]))).toBe(0);
    try {
      Date.now = () => now() + 25 * 3_600_000;
      expect(await deleteCompacted(a.ledger, node([]))).toBe(0);
      expect(await deleteCompacted(a.ledger, node([state]))).toBe(0);
      expect(await deleteCompacted(a.ledger, node([state, archive]))).toBeGreaterThan(0);
    } finally {
      Date.now = now;
    }
    expect((await a.bodies())).toHaveLength(10);
  });

  it.each([1, 2, 3, 4, 5, 6])("ends the same on every device as replaying everything, whatever the order (%i)", async (seed) => {
    let state = seed * 7919;
    const random = (n: number) => Math.floor((state = (state * 48271) % 2147483647) / 2147483647 * n);
    let snapshots = 0;
    const { workspaceId, a, all, content } = await workspace();
    const { id } = await a.say("shared");
    const devices: Device[] = [a];
    for (let i = 0; i < 3; i++) devices.push(await open(workspaceId, { ...a.who, replica: crypto.randomUUID() }, all));
    await sync(...devices);
    const everything = new Map<string, Commit>();
    const collect = async () => {
      for (const { ledger } of devices) {
        await ledger.flush();
        for (const commit of await ledger.missing({}, true)) everything.set(commit.hash, structuredClone(commit));
      }
    };
    for (let step = 0; step < 120; step++) {
      const at = random(devices.length);
      const device = devices[at];
      const what = random(20);
      if (what < 9) await device.say(`s${step}`);
      else if (what < 12) await device.edit(id, `edit ${step}`);
      else if (what < 17) await send(device, devices[random(devices.length)]);
      else if (what === 17) {
        await collect();
        devices[at] = await open(workspaceId, device.who, all, device.store);
      } else if (what === 18) snapshots += (await createWorkspaceSnapshot(device.ledger, random(15), content)) ? 1 : 0;
      else if (device.ledger.snapshotForBootstrap() && devices.every((d) => d.ledger.snapshotForBootstrap()?.commit.hash === device.ledger.snapshotForBootstrap()!.commit.hash)) {
        await collect();
        await device.ledger.compactSnapshot();
      }
    }
    await sync(...devices);
    for (let i = 0; i < 4 && devices.some((d) => d.ledger.lateCommits().length); i++) {
      await createWorkspaceSnapshot(devices[0].ledger, 5, content);
      await sync(...devices);
    }
    await collect();
    expect(snapshots).toBeGreaterThan(0);
    const plain = await open(workspaceId, await signer(), null);
    await plain.ledger.accept([...everything.values()]);
    const expected = await tables(plain.ledger);
    for (const device of devices) {
      expect(device.ledger.lateCommits()).toEqual([]);
      expect(await tables(device.ledger)).toBe(expected);
    }
  }, 60_000);
});

describe("compacting around an update of a packaged plugin", () => {
  const current = resolveDeclared({ manifest: tasksManifest as PluginManifest } as ClientPlugin);
  const older: DeclaredManifest = {
    ...current, version: "1",
    tables: current.tables.map((table) => ({
      ...table, columns: Object.fromEntries(Object.entries(table.columns).filter(([column]) => column !== "content_until")) as typeof table.columns,
    })),
  };
  const register = (on: Device, action: "add-plugin" | "update-plugin", manifest: DeclaredManifest) =>
    on.api.plugin("channels").call(action, {
      plugin_id: "tasks", version: manifest.version, manifest: JSON.stringify(manifest), package: `mwc:${"0".repeat(64)}`,
    });
  const addTask = (on: Device, title: string) => on.api.plugin("tasks").insert("tasks_tasks", { channel_id: 1, title, deleted: false });
  const titles = async (on: Device) => (await on.api.plugin("tasks").read("tasks_tasks")).map((task) => task.title).sort();

  it("keeps the update's columns when it reads a state from before it", async () => {
    const { workspaceId, a, all, content } = await workspace();
    await register(a, "add-plugin", older);
    await addTask(a, "before");
    for (let i = 0; i < 10; i++) await a.say(`m${i}`);
    await createWorkspaceSnapshot(a.ledger, 2, content);
    await register(a, "update-plugin", current);
    await a.ledger.reregister();
    await addTask(a, "after");
    expect(await titles(a)).toEqual(["after", "before"]);

    await a.ledger.flush();
    const again = await open(workspaceId, a.who, all, a.store);
    await again.ledger.reregister();
    await addTask(again, "reopened");
    expect(await titles(again)).toEqual(["after", "before", "reopened"]);
  });

  it("gives a new member a state from before the update that was made after it", async () => {
    const { workspaceId, a, all, content } = await workspace();
    await register(a, "add-plugin", older);
    await addTask(a, "before");
    for (let i = 0; i < 10; i++) await a.say(`m${i}`);
    await register(a, "update-plugin", current);
    await a.ledger.reregister();
    await addTask(a, "after");
    await createWorkspaceSnapshot(a.ledger, 5, content);

    const b = await open(workspaceId, await signer(), all);
    await b.ledger.accept(await a.ledger.missing({}));
    await b.ledger.reregister();
    expect(await titles(b)).toEqual(["after", "before"]);
  });

  const notes: DeclaredManifest = {
    name: "notes", version: "1", tables: [{ name: "notes_items", parent: null, columns: { channel_id: "bigint", body: "text" }, channel: true }],
  };
  const addNotes = (on: Device) => on.api.plugin("channels").call("add-plugin", {
    plugin_id: "notes", version: "1", manifest: JSON.stringify(notes), package: `mwc:${"0".repeat(64)}`,
  });

  it("gives a new member a state from before another member added a plugin that was made after it", async () => {
    const { workspaceId, a, all, content } = await workspace();
    const editor = await open(workspaceId, await signer(), all);
    const { id: editors } = await a.api.plugin("roles").call<{ id: number }>("create-role", { name: "editors", permissions: "manage_plugins" });
    await a.api.plugin("roles").call("assign-role", { user_id: userNumberOf(editor.who.author), role_id: editors });
    for (let i = 0; i < 10; i++) await a.say(`m${i}`);
    await send(a, editor);
    await addNotes(editor);
    await send(editor, a);
    await createWorkspaceSnapshot(a.ledger, 5, content);

    const b = await open(workspaceId, await signer(), all);
    await b.ledger.accept(await a.ledger.missing({}));
    await b.ledger.settleSnapshots();
    expect(await b.bodies()).toEqual(await a.bodies());
    expect(b.ledger.has("channels", "channels_plugins", Number((await a.api.plugin("channels").read("channels_plugins"))[0].id))).toBe(true);
  });

  it("opens from a checkpoint saved before a plugin was added", async () => {
    const { workspaceId, a, all } = await workspace();
    for (let i = 0; i < 600; i++) await a.say(`m${i}`);
    await addNotes(a);
    await a.ledger.flushCheckpoint();
    const saved = (await a.store.loadCheckpoint())!;
    expect(saved.index).toBeLessThan(a.ledger.commitCount);
    expect(saved.tables.map(([key]) => key)).toContain("notes/notes_items");
    const warned = vi.spyOn(console, "warn");
    const again = await open(workspaceId, a.who, all, a.store);
    expect(await again.bodies()).toHaveLength(600);
    expect(warned).not.toHaveBeenCalled();
    warned.mockRestore();
  });

  it.each(["added", "updated"])("opens without replaying the whole history after a plugin was %s", async (what) => {
    const { workspaceId, a } = await workspace();
    if (what === "updated") await register(a, "add-plugin", older);
    for (let i = 0; i < 600; i++) await a.say(`m${i}`);
    await (what === "updated" ? register(a, "update-plugin", current) : addNotes(a));
    await a.ledger.reregister();
    await a.ledger.flushCheckpoint();
    const replays = vi.spyOn(Ledger.prototype, "reregister");
    const again = await open(workspaceId, a.who, null, a.store);
    expect(replays).not.toHaveBeenCalled();
    if (what === "updated") await addTask(again, "reopened");
    expect(await again.bodies()).toHaveLength(600);
    replays.mockRestore();
  });

  it("takes a snapshot up again that an earlier version couldn't read", async () => {
    const { workspaceId, a, all, content } = await workspace();
    for (let i = 0; i < 10; i++) await a.say(`m${i}`);
    const { hash } = (await createWorkspaceSnapshot(a.ledger, 5, content))!;
    const store = durable();
    const who = await signer();
    const b = await open(workspaceId, who, null, store);
    await b.ledger.accept(await a.ledger.missing({}));
    expect(await b.bodies()).not.toEqual(await a.bodies());
    await b.ledger.flushCheckpoint();
    await store.saveCheckpoint(workspaceId, {
      ...(await store.loadCheckpoint())!, refused: [[hash, "Snapshot tables don't match this workspace's registered data."]],
    });
    const again = await open(workspaceId, who, all, store);
    expect(await again.bodies()).toEqual(await a.bodies());
  });
});
