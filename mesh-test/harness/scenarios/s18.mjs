// S18 the life of a compacted workspace: s12's replica of a real history, shared by two members. One of them compacts
// it while the other writes without a connection. The late changes come in, it is compacted again, both delete their old
// changes, and a third member joins with only what is left. Everyone has to end up with the same rows, be able to write,
// and never freeze for longer than --freeze-ms.
//
// What the app does by itself after hours (core/compaction.ts: the wait before a snapshot, the day before old changes go,
// a node holding the archive) is called directly. Nothing newer is kept out of the snapshots (`keep` 0), so a change
// made offline is a late one without 10,000 others first.
import * as d from "../lib/driver.mjs";
import { attempt, intArg, seconds, sleep } from "../lib/util.mjs";
import { cut, heal } from "./common.mjs";
import s12 from "./s12.mjs";

export default async function s18(ctx) {
  const { run, args, clients } = ctx;
  const freezeMs = intArg(args, "freeze-ms", 1500);
  if (clients.length < 3) {
    run.assert("s18.setup", "at least 3 apps", false, { apps: clients.length });
    return {};
  }
  const [owner, member, newcomer] = clients;
  const shared = await s12({ ...ctx, clients: [owner, member], args: { ...args, history: "full", "within-s": 120 } });
  run.clients = clients;
  const id = shared.serverId;
  if (!id) return shared;
  const channel = await d.chatChannel(owner, id);
  const steps = {};

  // Every step: its longest freeze on each app, then the same rows everywhere.
  async function step(name, apps, act) {
    await Promise.all(apps.map((c) => c.eval(startWatch, undefined, 15_000, "s18 watch")));
    const done = await attempt(act);
    const same = await agree(apps, id);
    const freezes = Object.fromEntries(await Promise.all(apps.map(async (c) => [c.name, await c.eval(() => Math.round(window.__s18.longest), undefined, 30_000, "s18 freeze")])));
    steps[name] = { value: done.value, error: done.error, ...same, freezes };
    run.assert(`s18.${name}`, `${name}: works, and everyone has the same rows`, done.ok && same.agreed, steps[name]);
    // Joining draws the whole workspace at once.
    const limit = name === "join" ? 2 * freezeMs : freezeMs;
    run.assert(`s18.${name}.smooth`, `${name}: no freeze over ${seconds(limit)}`, Object.values(freezes).every((ms) => ms <= limit), freezes);
    return done.value;
  }
  const write = (c, tag) => c.eval(writeBoth, { id, channel, tag }, 60_000, "s18 write");

  await step("before", [owner, member], async () => [await write(owner, "owner-before"), await write(member, "member-before")]);
  await step("compact", [owner, member], async () => {
    await d.schedulePosts(member, id, channel, ["mwt|s18-late-1", "mwt|s18-late-2"], [8_000, 9_000]);
    await cut(ctx, member);
    try {
      await sleep(12_000);
      await write(owner, "while-apart");
      return await owner.eval(compact, { id }, 300_000, "s18 compact");
    } finally {
      await heal(ctx, member);
    }
  });
  const late = await step("late", [owner, member], async () => {
    const sent = await d.scheduledPosts(member);
    const made = await owner.eval(compact, { id }, 300_000, "s18 compact late");
    if (made.index === null) throw new Error("There was nothing to compact.");
    return { sent, made };
  });
  const shown = await d.messageTags(owner, id, channel);
  run.assert("s18.late.applied", "what was written without a connection is there after the next compaction",
    late?.sent?.length === 2 && late.sent.every((post) => post.ok && shown.tags.includes(post.tag)), { sent: late?.sent });
  await step("delete", [owner, member], () => Promise.all([owner, member].map((c) => c.eval(deleteOld, { id }, 300_000, "s18 delete"))));
  await step("after", [owner, member], async () => [await write(owner, "owner-after"), await write(member, "member-after")]);
  await step("join", [owner, member, newcomer], async () => (await d.joinServer(newcomer, await d.invite(owner, id))).at);
  await step("newcomer", [owner, member, newcomer], () => write(newcomer, "newcomer"));
  run.number("s18", steps);
  return { ...shared, steps };
}

function startWatch() {
  window.__s18?.stop();
  let last = performance.now();
  const W = (window.__s18 = { longest: 0 });
  const timer = setInterval(() => {
    const now = performance.now();
    W.longest = Math.max(W.longest, now - last - 50);
    last = now;
  }, 50);
  W.stop = () => clearInterval(timer);
}

async function agree(apps, id) {
  let digests = [];
  for (const until = Date.now() + 90_000; Date.now() < until; await sleep(1500)) {
    digests = await Promise.all(apps.map((c) => attempt(() => c.eval(digestTables, { id }, 60_000, "s18 rows"))));
    if (digests.every((r) => r.ok && r.value?.all === digests[0].value?.all)) break;
  }
  const values = digests.map((r) => r.value ?? { error: r.error, tables: {} });
  const keys = new Set(values.flatMap((v) => Object.keys(v.tables)));
  const differing = [...keys].filter((key) => new Set(values.map((v) => v.tables[key])).size > 1);
  return {
    agreed: values.every((v) => v.all && v.all === values[0].all), differing: differing.slice(0, 12),
    commits: values.map((v) => v.commits ?? v.error), rows: values.map((v) => v.rows),
  };
}

async function digestTables({ id }) {
  const { workspaceLedger } = await import("/src/core/serverless.ts");
  const ledger = workspaceLedger(id);
  if (!ledger) return null;
  await ledger.flush();
  const hash = async (text) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].slice(0, 8)
    .map((b) => b.toString(16).padStart(2, "0")).join("");
  const tables = {};
  let rows = 0;
  for (const key of [...ledger.tables.keys()].sort()) {
    const found = [...ledger.tables.get(key)].sort(([a], [b]) => a - b);
    if (!found.length) continue;
    rows += found.length;
    tables[key] = `${found.length}:${await hash(JSON.stringify(found.map(([row, { values, creator }]) => [row, creator, Object.entries(values).sort(([a], [b]) => (a < b ? -1 : 1))])))}`;
    await new Promise((resolve) => setTimeout(resolve));
  }
  return { all: await hash(JSON.stringify(tables)), tables, rows, commits: ledger.log().length };
}

async function writeBoth({ id, channel, tag }) {
  const { workspaceApi } = await import("/src/core/workspaces.ts");
  const api = workspaceApi(id);
  await api.plugin("chat").call("post-message", { channel_id: channel, body: `mwt|s18-${tag}` });
  // Tasks and their columns belong to a plugin that some of these histories got long after they began.
  const { addTask } = await import("/src/plugins/builtin/tasks/data.ts");
  const tasks = api.plugin("tasks");
  const columns = (await tasks.read("tasks_columns")).filter((column) => !column.deleted);
  let problem = "there is no board to write to";
  for (const board of new Set(columns.map((column) => Number(column.channel_id)))) {
    try {
      await addTask(tasks, board, `s18-${tag}`, null);
      return { board };
    } catch (e) {
      problem = e.message;
    }
  }
  throw new Error(`No task added: ${problem}`);
}

async function compact({ id }) {
  const { workspaceLedger } = await import("/src/core/serverless.ts");
  const { createWorkspaceSnapshot } = await import("/src/core/workspaceSnapshots.ts");
  const started = Date.now();
  const commit = await createWorkspaceSnapshot(workspaceLedger(id), 0);
  return { ms: Date.now() - started, index: commit?.snapshot.index ?? null };
}

async function deleteOld({ id }) {
  const { workspaceLedger } = await import("/src/core/serverless.ts");
  const ledger = workspaceLedger(id);
  await ledger.settleSnapshots();
  const deleted = await ledger.compactSnapshot();
  if (!deleted) throw new Error("Nothing was deleted.");
  return deleted;
}
