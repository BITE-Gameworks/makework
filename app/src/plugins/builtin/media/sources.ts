// The channels a media channel takes files from: which are connected, what is in them, and the files its own things
// are linked to. A linked thing keeps the last version it used, follows new ones unless locked, and stays after its
// source is gone.
import { createEffect, createMemo, createSignal, mapArray, onCleanup } from "solid-js";
import { ShownError } from "../../../api/client";
import { createLive } from "../../live";
import { createQuiet } from "../../quiet";
import type { ChannelContext, SourceChannel, SourceItem } from "../../types";

export interface FileLink { channelId: number; itemId: number; locked: boolean }
export const sourceDrag = "application/x-makework-source-file";

export interface SourceRow { item: SourceItem; depth: number }

// A channel's folders and usable files as tree rows, without folders that hold none. A search shows every match.
export function sourceRows(items: readonly SourceItem[], usable: (item: SourceItem) => boolean, isOpen: (id: number) => boolean, query = ""): SourceRow[] {
  const term = query.trim().toLowerCase();
  const inside = new Map<number | null, SourceItem[]>();
  for (const item of items) {
    if (item.kind === "file" && !(usable(item) && item.name.toLowerCase().includes(term))) continue;
    const list = inside.get(item.parentId);
    if (list) list.push(item);
    else inside.set(item.parentId, [item]);
  }
  const rowsIn = (parentId: number | null, depth: number): SourceRow[] =>
    (inside.get(parentId) ?? [])
      .sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name, undefined, { numeric: true }) : a.kind === "folder" ? -1 : 1))
      .flatMap((item) => {
        if (item.kind === "file") return [{ item, depth }];
        const rows = rowsIn(item.id, depth + 1);
        return rows.length ? [{ item, depth }, ...(term || isOpen(item.id) ? rows : [])] : [];
      });
  return rowsIn(null, 0);
}

export function createSources(ctx: ChannelContext, options: {
  // This plugin's table of connections: rows of source_id.
  table: string;
  usable(item: SourceItem): boolean;
  linked(): FileLink[];
}) {
  const where = { channel_id: ctx.channel.id };
  // Workspaces with an older version of the plugin have no such table.
  const stored = createLive<{ id: number; channelId: number }[]>(ctx.api, [], () => ctx.channel.id, async () =>
    (await ctx.api.read(options.table, where).catch(() => [])).map((r) => ({ id: Number(r.id), channelId: Number(r.source_id) })));
  const available = () => (ctx.sources?.channels() ?? []).filter((c) => c.id !== ctx.channel.id);
  const connected = createMemo<SourceChannel[]>(() => {
    const ids = new Set(stored.value.map((r) => r.channelId));
    return available().filter((c) => ids.has(c.id));
  });

  const quiet = createQuiet(() => ctx.active());
  const watched = createMemo(() => {
    const there = new Set(available().map((c) => c.id));
    return [...new Set([...connected().map((c) => c.id), ...options.linked().map((l) => l.channelId)])].filter((id) => there.has(id));
  });
  const lists = mapArray(watched, (id) => {
    const [items, setItems] = createSignal<ReadonlyMap<number, SourceItem>>();
    let latest = 0;
    const load = async () => {
      const request = ++latest;
      const list = await ctx.sources!.list(id).catch(() => null);
      if (list && request === latest) setItems(new Map(list.map((item) => [item.id, item])));
    };
    quiet.run(() => void load());
    // Many files added at once are read once.
    let waiting: ReturnType<typeof setTimeout> | undefined;
    onCleanup(ctx.sources!.watch(id, () => {
      clearTimeout(waiting);
      waiting = setTimeout(() => quiet.run(() => void load()), 150);
    }));
    onCleanup(() => clearTimeout(waiting));
    return { id, items };
  });
  const itemsOf = (channelId: number) => lists().find((l) => l.id === channelId)?.items();

  async function connect(id: number, on: boolean) {
    const change = async (add: boolean) => {
      const rows = (await ctx.api.read(options.table, where)).filter((r) => Number(r.source_id) === id);
      if (add && !rows.length) await ctx.api.insert(options.table, { ...where, source_id: id });
      if (!add) for (const row of rows) await ctx.api.delete(options.table, { id: Number(row.id) });
      await stored.refresh();
    };
    try {
      await change(on);
    } catch (e) {
      if (/table|column/i.test((e as Error).message)) throw new ShownError("Connecting channels needs a newer version of this plugin in the workspace: update it from the bar above.");
      throw e;
    }
    const name = available().find((c) => c.id === id)?.name ?? "channel";
    ctx.history.push({ label: `${on ? "Connect" : "Disconnect"} ${name}`, icon: "link", undo: () => change(!on), redo: () => change(on) });
  }

  return {
    available, connected, connect, itemsOf, usable: options.usable,
    // Where new files go: the first connected channel that takes them.
    target: () => connected().find((c) => c.canAdd),
    // The file a link points at: undefined while it isn't known, null when it is gone.
    linkedItem(link: FileLink): SourceItem | null | undefined {
      if (!watched().includes(link.channelId)) return null;
      const items = itemsOf(link.channelId);
      return items && (items.get(link.itemId) ?? null);
    },
    // The file to use, made first when it is live work nobody used before.
    ready: (channelId: number, item: SourceItem) => ctx.sources!.ready(channelId, item.id),
    nameOf: (channelId: number) => available().find((c) => c.id === channelId)?.name ?? "",
  };
}

export type Sources = ReturnType<typeof createSources>;

// Saves the newest version of what follows its source.
export function followSources<T extends { id: number; url: string; link: FileLink | null }>(options: {
  sources: Sources; saved(): T[]; canEdit(): boolean; save(thing: T, item: SourceItem): Promise<unknown>;
}) {
  const sent = new Set<string>();
  createEffect(() => {
    if (!options.canEdit()) return;
    for (const thing of options.saved()) {
      const item = newerItem(options.sources, thing);
      const key = item && `${thing.id} ${item.url}`;
      if (!key || sent.has(key)) continue;
      sent.add(key);
      // Forgotten once saved, so a thing that an undo took back follows again. One that failed isn't tried twice.
      void options.save(thing, item).then(() => sent.delete(key), () => {});
    }
  });
}

// The version of its source a thing should show, when that isn't the one it was saved with.
export function newerItem(sources: Pick<Sources, "linkedItem">, thing: { url: string; link: FileLink | null }): SourceItem | null {
  const item = thing.link && !thing.link.locked ? sources.linkedItem(thing.link) : null;
  return item?.url && item.url !== thing.url ? item : null;
}
