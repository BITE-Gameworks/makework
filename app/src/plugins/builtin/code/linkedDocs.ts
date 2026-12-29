// The documentation linked to a code view, as it is now: what the linked channels have, and the text of the pages that are
// ticked or folded out. Read only while the Docs panel shows it or suggestions send it, and again when a channel changes.
// Without language models there is no panel; it comes back as it was.
import { createEffect, createMemo, createSignal, mapArray, on, onCleanup, type Accessor } from "solid-js";
import { userMessage } from "../../../api/client";
import { aiOn } from "../../../core/ai";
import type { ChannelContext, ReferenceItem } from "../../types";
import { docsChoice, itemKey, linkChannel, type Tick } from "./docsChoice";
import { passagesOf, readItem, type Found, type ReadItem } from "./docsPassages";
import { channelKey, rowKey } from "./docsRows";
import { rememberDocs, rememberedDocs } from "./panels";

// Changes this close together are read once.
const settleMs = 150;
// What couldn't be read is tried again after a while: someone who has it may have come online.
const retryMs = 30_000;

export type LinkedDocs = ReturnType<typeof createLinkedDocs>;

const sameList = <T>(a: readonly T[], b: readonly T[]) => a.length === b.length && a.every((value, i) => value === b[i]);
const samePage = (a: ReadItem | null, b: ReadItem | null) => a === b || (!!a && !!b && a.title === b.title && a.text === b.text && a.web === b.web);
// rowKey the other way.
const partsOf = (key: string) => ({ channel: Number(key.slice(0, key.indexOf("/"))), item: key.slice(key.indexOf("/") + 1) });

// `sending`: suggestions take the ticked passages now.
export function createLinkedDocs(ctx: ChannelContext, place: string, sending: Accessor<boolean>) {
  const source = ctx.references;
  const remembered = rememberedDocs(place);
  const [wanted, setWanted] = createSignal(remembered.open);
  const open = createMemo(() => wanted() && aiOn("text"));
  const [unfolded, setUnfolded] = createSignal<ReadonlySet<string>>(new Set(remembered.unfolded));
  const [query, setQuery] = createSignal("");
  createEffect(on([wanted, unfolded], () => rememberDocs(place, { open: wanted(), unfolded: [...unfolded()] }), { defer: true }));

  const available = createMemo(() => source?.channels() ?? []);
  const isAvailable = (id: number) => available().some((channel) => channel.id === id);
  const linked = createMemo(() => docsChoice(place).channels.flatMap((id) => available().find((channel) => channel.id === id) ?? []));

  const linkedIds = createMemo(() => linked().map((channel) => channel.id), [], { equals: sameList });
  const watched = createMemo(mapArray(linkedIds, (id) => {
    const [version, setVersion] = createSignal(0);
    let waiting: ReturnType<typeof setTimeout> | undefined;
    onCleanup(source!.watch(id, () => {
      clearTimeout(waiting);
      waiting = setTimeout(() => setVersion((n) => n + 1), settleMs);
    }));
    onCleanup(() => clearTimeout(waiting));
    return { id, version };
  }));
  const versionOf = (id: number) => watched().find((channel) => channel.id === id)?.version();

  // Something of a channel: undefined until it was read, an error when it can't be. A hidden view reads nothing.
  function createRead<T>(channel: number, read: () => Promise<T>, same: (a: T, b: T) => boolean = () => false): Accessor<T | Error | undefined> {
    const [value, setValue] = createSignal<T | Error | undefined>();
    const [attempt, setAttempt] = createSignal(0);
    let latest = "";
    let retry: ReturnType<typeof setTimeout> | undefined;
    createEffect(() => {
      const wanted = `${versionOf(channel)} ${attempt()}`;
      if (!ctx.active() || wanted === latest) return;
      latest = wanted;
      clearTimeout(retry);
      read().then((found) => {
        if (wanted === latest) setValue((before) => (before !== undefined && !(before instanceof Error) && same(before, found) ? before : found));
      }, (e) => {
        if (wanted !== latest) return;
        setValue(() => new Error(userMessage(e)));
        retry = setTimeout(() => setAttempt((n) => n + 1), retryMs);
      });
    });
    onCleanup(() => {
      latest = "stopped";
      clearTimeout(retry);
    });
    return value;
  }

  const isOpen = (key: string) => !!query().trim() || unfolded().has(key);
  const shownChannels = createMemo(() => (open() ? linkedIds().filter((id) => isOpen(channelKey(id))) : []), [], { equals: sameList });
  const topLists = createMemo(mapArray(shownChannels, (channel) => ({ channel, inside: "", items: createRead(channel, () => source!.list(channel)) })));
  type List = { channel: number; inside: string; items: Accessor<ReferenceItem[] | Error | undefined> };
  const itemsOf = (lists: readonly List[], wanted: (key: string, item: ReferenceItem) => boolean) => lists.flatMap(({ channel, items }) => {
    const found = items();
    return Array.isArray(found) ? found.map((item) => ({ key: rowKey(channel, item.id), item })).filter(({ key, item }) => wanted(key, item)).map(({ key }) => key) : [];
  });
  const insideKeys = createMemo(() => itemsOf(topLists(), (key, item) => !!item.more && isOpen(key)), [], { equals: sameList });
  const insideLists = createMemo(mapArray(insideKeys, (key) => {
    const { channel, item } = partsOf(key);
    return { channel, inside: item, items: createRead(channel, () => source!.list(channel, item)) };
  }));

  const pageKeys = createMemo(() => {
    const ticked = open() || sending() ? docsChoice(place).ticks.filter((tick) => isAvailable(tick.channel)).map(itemKey) : [];
    const foldedOut = itemsOf([...topLists(), ...insideLists()], (key, item) => item.text && unfolded().has(key));
    return [...new Set([...ticked, ...foldedOut])];
  }, [], { equals: sameList });
  const pages = createMemo(mapArray(pageKeys, (key) => {
    const { channel, item } = partsOf(key);
    const read = async () => {
      const text = await source!.read(channel, item);
      return text && readItem(text);
    };
    return { key, page: createRead(channel, read, samePage) };
  }));
  const pagesByKey = createMemo(() => new Map(pages().map(({ key, page }) => [key, page])));
  const pageOf = (channel: number, item: string) => pagesByKey().get(rowKey(channel, item))?.();
  const found = ({ channel, item }: Tick): Found | undefined => {
    if (!isAvailable(channel)) return "gone";
    const page = pageOf(channel, item);
    return page instanceof Error ? "away" : page === null ? "gone" : page;
  };
  const passages = createMemo(() => passagesOf(docsChoice(place).ticks, found));

  return {
    available, linked, open, query, setQuery, passages,
    toggle: () => setWanted(!wanted()),
    connect(id: number, on: boolean) {
      linkChannel(place, id, on);
      const others = [...unfolded()].filter((key) => Number.parseInt(key, 10) !== id);
      setUnfolded(new Set(on ? [...others, channelKey(id)] : others));
    },
    unfolded: (key: string) => unfolded().has(key),
    fold(key: string, on = !unfolded().has(key)) {
      const next = new Set(unfolded());
      if (on) next.add(key);
      else next.delete(key);
      setUnfolded(next);
    },
    listed: (channel: number, inside = "") => [...topLists(), ...insideLists()].find((list) => list.channel === channel && list.inside === inside)?.items(),
    sections(channel: number, item: string) {
      const page = pageOf(channel, item);
      return page instanceof Error || page === undefined ? page : page?.sections() ?? [];
    },
    // What suggestions send along.
    given: () => ({ passages: sending() ? passages() : [], limit: docsChoice(place).limit }),
  };
}
