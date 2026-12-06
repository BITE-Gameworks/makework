// What every channel of a workspace holds, read from the channel types' plugins (ClientPlugin.overview).
import { createEffect, createSignal, on, onCleanup } from "solid-js";
import type { PluginClient } from "../api/client";
import type { Row } from "../api/types";
import { linkContext } from "../core/links";
import { workspaceLedger } from "../core/serverless";
import { findChannel, workspaceApi, workspaces, type Channel } from "../core/workspaces";
import type { Commit } from "../p2p/log";
import { exportProviderFor, overviewProviderFor } from "../plugins/registry";
import type { ChannelOverview, OverviewContext } from "../plugins/types";
import { groupRows } from "../system/data";
import { afterSlides } from "../ui/transitions";
import { channelLinks, type WebLink } from "./links";

export type Summary = Omit<ChannelOverview, "texts">;
export interface ChannelSummary extends Summary { links: WebLink[]; changed?: number }

type Tables = Map<string, Promise<Map<unknown, Row[]>>>;

// When each row of the given plugins' tables was last changed, by "table:id", from the signed log: most tables don't
// keep it.
export function changeTimes(log: Iterable<{ commit: Pick<Commit, "time" | "ops">; rejected: string | null }>, plugins: ReadonlySet<string>): Map<string, number> {
  const times = new Map<string, number>();
  const now = Date.now();
  for (const { commit, rejected } of log) {
    if (rejected !== null) continue;
    // A member's clock can be ahead.
    const time = Math.min(commit.time, now);
    for (const op of commit.ops) {
      if (!plugins.has(op.ext)) continue;
      const key = `${op.table}:${op.id}`;
      if (time > (times.get(key) ?? 0)) times.set(key, time);
    }
  }
  return times;
}

// A channel's rows, from tables read and grouped once per pass over the channels.
export function tableReader(api: PluginClient, channelId: number, tables: Tables): OverviewContext["rows"] {
  return async (table, by) => {
    const column = by?.column ?? "channel_id";
    const key = `${api.name}:${table}:${column}`;
    let groups = tables.get(key);
    if (!groups) tables.set(key, groups = api.read(table).then((rows) => groupRows(rows, column)));
    const found = await groups;
    return [...(by ? by.ids : [channelId])].flatMap((id) => found.get(id) ?? []);
  };
}

async function summarize(workspaceId: string, channel: Channel, tables: Tables, times: ReadonlyMap<string, number>): Promise<ChannelSummary> {
  const context = linkContext(workspaceId, channel);
  const provider = overviewProviderFor(channel.type);
  if (!provider) {
    // A type without an overview still shows what it offers to other channels.
    const exports = await exportProviderFor(channel.type)?.list(context) ?? [];
    return {
      content: exports.length ? [{ title: "Exports", items: exports.map((e) => ({ title: e.name, icon: "image" })) }] : [],
      stats: [], members: [], contribution: "", links: [],
    };
  }
  const read = tableReader(context.api, channel.id, tables);
  let changed = 0;
  const { texts = [], ...overview } = await provider({
    ...context,
    rows: async (table, by) => {
      const rows = await read(table, by);
      for (const row of rows) changed = Math.max(changed, times.get(`${table}:${row.id}`) ?? 0);
      return rows;
    },
  });
  return {
    ...overview,
    content: overview.content.filter((group) => group.items.length > 0),
    stats: overview.stats.filter((stat) => stat.value !== 0),
    members: [...overview.members].sort((a, b) => b.count - a.count),
    links: channelLinks(texts, workspaceId, channel.id),
    changed: changed || undefined,
  };
}

const settleMs = 2000;
// Reading is work on this thread: the window gets its turn after this much of it.
const sliceMs = 12;
// Watch parties belong to voice channels.
const typeOfPlugin = (plugin: string) => (plugin === "watch" ? "voice" : plugin);

// Summaries by channel id, kept current while the view is open: a change reads the channels of that type again.
export function createSummaries(workspaceId: string) {
  const [summaries, setSummaries] = createSignal<ReadonlyMap<number, ChannelSummary>>(new Map());
  const [ready, setReady] = createSignal(false);
  const [done, setDone] = createSignal(0);
  const channels = () => workspaces.byId[workspaceId]?.channels ?? [];
  const stale = new Set<string>();
  let running = false;
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  // Nothing is kept of a channel that is gone or that the member no longer sees.
  const visible = (all: ReadonlyMap<number, ChannelSummary>) => new Map([...all].filter(([id]) => findChannel(workspaceId, id)));

  const run = async () => {
    if (running) return;
    running = true;
    await afterSlides();
    while (stale.size > 0 && !closed) {
      const types = new Set(stale);
      stale.clear();
      const tables: Tables = new Map();
      const plugins = new Set(channels().filter((c) => types.has(c.type)).map((c) => linkContext(workspaceId, c).api.name));
      const times = changeTimes(workspaceLedger(workspaceId)?.log() ?? [], plugins);
      const next = new Map(summaries());
      let sliceStart = performance.now();
      for (const { id, type } of channels().map((c) => ({ id: c.id, type: c.type }))) {
        const channel = types.has(type) && findChannel(workspaceId, id);
        if (!channel) continue;
        try {
          next.set(id, await summarize(workspaceId, channel, tables, times));
        } catch (e) {
          console.warn(`Overview of channel '${channel.name}' not read:`, e);
        }
        setDone((n) => n + 1);
        if (performance.now() - sliceStart < sliceMs) continue;
        await new Promise((resolve) => setTimeout(resolve));
        if (closed) return;
        sliceStart = performance.now();
      }
      setSummaries(visible(next));
      setReady(true);
    }
    running = false;
    if (!closed) setReady(true);
  };
  const refresh = (types: Iterable<string>, wait = settleMs) => {
    for (const type of types) stale.add(type);
    timer ??= setTimeout(() => {
      timer = undefined;
      void run();
    }, wait);
  };

  createEffect(on(() => channels().map((c) => c.id).join(), () => {
    setSummaries(visible);
    const unread = channels().filter((c) => !summaries().has(c.id)).map((c) => c.type);
    if (unread.length || !ready()) refresh(unread, 0);
  }));
  const stop = workspaceApi(workspaceId).onEvent((event) => {
    const type = typeOfPlugin(event.plugin);
    if (channels().some((c) => c.type === type)) refresh([type]);
  });
  onCleanup(() => {
    closed = true;
    clearTimeout(timer);
    stop();
  });
  return { summaries, ready, done };
}
