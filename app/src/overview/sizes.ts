// How much each channel of a workspace takes: its rows (messages, tasks, cells...) and the files they point to, in all,
// on this device and on the workspace's nodes. Rows are always here; a file is here once it was synced or opened.
import { createEffect, createMemo, createSignal, on, onCleanup } from "solid-js";
import type { Row } from "../api/types";
import { contentRef, isLocal, refHash } from "../core/content";
import { workspaceLedger } from "../core/serverless";
import { contentSize } from "../core/stream";
import { workspaceApi } from "../core/workspaces";
import { contentHosting, holdsAskMax, nodeLinkOf } from "../p2p/nodes";
import { rowParents } from "../p2p/policy";

// `nodes`: what the nodes reached now hold; null while none is reached.
export interface Size { here: number; nodes: number | null; total: number }

// What one channel (or the workspace outside any channel, `null`) holds: bytes of rows, and files by hash with their
// size (null when no row says and the file isn't here to measure).
interface Held { rows: number; files: Map<string, number | null> }
interface Measured { held: Map<number | null, Held>; history: number; onNodes: Set<string> | null }

const refs = /mwc:[a-f0-9]{64}/g;
const sliceMs = 8;
const settleMs = 2000;
const encoder = new TextEncoder();
const bytesOf = (value: unknown) => encoder.encode(JSON.stringify(value)).length;

// Runs `work` for each item, giving the window its turn every few ms. False when stopped.
async function eachSliced<T>(items: Iterable<T>, stopped: () => boolean, work: (item: T) => void | Promise<void>): Promise<boolean> {
  let start = performance.now();
  for (const item of items) {
    await work(item);
    if (performance.now() - start < sliceMs) continue;
    await new Promise((resolve) => setTimeout(resolve));
    if (stopped()) return false;
    start = performance.now();
  }
  return true;
}

// Which files a node reached now keeps: whole, or all its pieces where the file is split across nodes.
async function heldByNodes(workspaceId: string, sizes: Map<string, number | null>): Promise<Set<string> | null> {
  const link = nodeLinkOf(workspaceId);
  if (!link || !link.onlineNodes().size) return null;
  const hashes = [...sizes.keys()];
  const held = new Set<string>();
  for (let i = 0; i < hashes.length; i += holdsAskMax) for (const hash of await link.askHoldings(hashes.slice(i, i + holdsAskMax))) held.add(hash);
  for (const hash of hashes) {
    if (held.has(hash)) continue;
    const hosting = contentHosting(workspaceId, hash, sizes.get(hash) ?? null);
    const keepers = hosting?.striped ? hosting.nodes.filter((n) => n.shouldHold) : [];
    if (keepers.length && keepers.every((n) => n.status === "holds")) held.add(hash);
  }
  return held;
}

async function measure(workspaceId: string, stopped: () => boolean): Promise<Measured | null> {
  const api = workspaceApi(workspaceId);
  const tables = new Map<string, { rows: Row[]; tree: boolean }>();
  for (const plugin of await api.describe(true)) {
    if (plugin.name === "channels") continue;
    for (const table of plugin.tables) {
      const columns = new Set(table.columns.map((c) => c.name));
      tables.set(`${plugin.name}/${table.name}`, { rows: await api.plugin(plugin.name).read(table.name), tree: columns.has("parent_id") && columns.has("deleted") });
      await new Promise((resolve) => setTimeout(resolve));
      if (stopped()) return null;
    }
  }
  const byId = new Map([...tables].map(([key, { rows }]) => [key, new Map(rows.map((r) => [r.id, r]))]));
  const channelOf = (key: string, row: Row | undefined): number | null => {
    for (let depth = 0; row && depth < 4; depth++) {
      if (typeof row.channel_id === "number") return row.channel_id;
      const parent = rowParents[key];
      if (!parent || typeof row[parent.column] !== "number") return null;
      key = `${parent.ext}/${parent.table}`;
      row = byId.get(key)?.get(row[parent.column] as number);
    }
    return null;
  };
  // In a folder tree a row under a deleted folder is deleted too, as nodes count it (node/host.ts).
  const gone = new Map<string, boolean>();
  const deleted = (key: string, tree: boolean, row: Row | undefined, depth = 0): boolean => {
    if (!row || row.deleted === true) return true;
    if (!tree || typeof row.parent_id !== "number" || depth > 64) return false;
    const id = `${key}/${row.id}`;
    let result = gone.get(id);
    if (result === undefined) gone.set(id, result = deleted(key, tree, byId.get(key)?.get(row.parent_id), depth + 1));
    return result;
  };

  const held = new Map<number | null, Held>();
  for (const [key, { rows, tree }] of tables) {
    const done = await eachSliced(rows, stopped, (row) => {
      const channel = channelOf(key, row);
      const into = held.get(channel) ?? held.set(channel, { rows: 0, files: new Map() }).get(channel)!;
      const text = JSON.stringify(row);
      into.rows += encoder.encode(text).length;
      if (!text.includes("mwc:") || deleted(key, tree, row)) return;
      const own = [row.url, row.hash, row.content].map((v) => refHash(typeof v === "string" ? v : null)).filter(Boolean);
      for (const match of text.matchAll(refs)) {
        const hash = match[0].slice(4);
        const size = own.length === 1 && own[0] === hash && typeof row.size === "number" ? row.size : null;
        if (size !== null || !into.files.has(hash)) into.files.set(hash, size);
      }
    });
    if (!done) return null;
  }
  for (const entry of held.values())
    for (const [hash, size] of entry.files) if (size === null) entry.files.set(hash, await contentSize(hash));

  let history = 0;
  if (!await eachSliced(workspaceLedger(workspaceId)?.log() ?? [], stopped, ({ commit }) => void (history += bytesOf(commit)))) return null;
  const sizes = new Map([...held.values()].flatMap((h) => [...h.files]));
  return { held, history, onNodes: await heldByNodes(workspaceId, sizes) };
}

function sizeOf(held: Held, onNodes: Set<string> | null): Size {
  let here = held.rows;
  let nodes = 0;
  let total = held.rows;
  for (const [hash, size] of held.files) {
    if (size === null) continue;
    total += size;
    if (isLocal(contentRef(hash))) here += size;
    if (onNodes?.has(hash)) nodes += size;
  }
  return { here, nodes: onNodes ? nodes : null, total };
}

// Sizes by channel id once `active`, kept current as the workspace changes; `workspace` adds what is outside channels
// and the signed history, files counted once however many channels use them. `measuring` until the first count is in.
export function createSizes(workspaceId: string, active: () => boolean) {
  const [measured, setMeasured] = createSignal<Measured | null>(null);
  let closed = false;
  let running = false;
  let again = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const run = async () => {
    if (running) return void (again = true);
    running = true;
    do {
      again = false;
      try {
        const next = await measure(workspaceId, () => closed);
        if (next) setMeasured(next);
      } catch (e) {
        console.warn("Workspace sizes not read:", e);
      }
    } while (again && !closed);
    running = false;
  };
  const refresh = (wait: number) => {
    if (!active()) return;
    clearTimeout(timer);
    timer = setTimeout(() => void run(), wait);
  };

  createEffect(on(active, (on) => on && refresh(0)));
  const stop = workspaceApi(workspaceId).onEvent(() => refresh(settleMs));
  onCleanup(() => {
    closed = true;
    clearTimeout(timer);
    stop();
  });

  const channels = createMemo(() => {
    const all = measured();
    const sizes = new Map<number, Size>();
    for (const [id, held] of all?.held ?? []) if (id !== null) sizes.set(id, sizeOf(held, all!.onNodes));
    return sizes;
  });
  const workspace = createMemo((): Size | undefined => {
    const all = measured();
    if (!all) return undefined;
    const merged: Held = { rows: all.history, files: new Map() };
    for (const held of all.held.values()) {
      merged.rows += held.rows;
      for (const [hash, size] of held.files) if (size !== null || !merged.files.has(hash)) merged.files.set(hash, size);
    }
    return sizeOf(merged, all.onNodes);
  });
  // The channel's files on this device: their bytes, and how many of those no node reached now is known to keep (nodes
  // can't be asked: null).
  const local = (channelId: number): { hashes: string[]; bytes: number; unsure: number | null } => {
    const all = measured();
    const held = all?.held.get(channelId);
    const out = { hashes: [] as string[], bytes: 0, unsure: all?.onNodes ? 0 : null as number | null };
    for (const [hash, size] of held?.files ?? []) {
      if (!isLocal(contentRef(hash))) continue;
      out.hashes.push(hash);
      out.bytes += size ?? 0;
      if (out.unsure !== null && !all!.onNodes!.has(hash)) out.unsure += size ?? 0;
    }
    return out;
  };
  return { channels, workspace, local, refresh: () => refresh(0), measuring: () => !measured() };
}
