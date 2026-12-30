// The shelves of the linked channels (docsIndex.ts): made in the background once the AI finds its own docs, and anew where
// pages change.
import { batch, createEffect, createSignal, on, onCleanup, untrack, type Accessor } from "solid-js";
import type { ChannelContext, ReferenceItem } from "../../types";
import { makeShelf, type PagePlace, type ReadPage, type Shelf } from "./docsIndex";

// A channel that changes is likely being written in, so it is read again once it rested.
const writtenMs = 30_000;
// What couldn't be read is tried again after a while: someone who has it may have come online.
const retryMs = 60_000;

type References = NonNullable<ChannelContext["references"]>;

const signatureOf = (items: readonly ReferenceItem[]): string => JSON.stringify(items.map(({ id, title, size }) => [id, title, size]));

export function createShelves(references: References | undefined, linked: Accessor<number[]>, enabled: Accessor<boolean>) {
  const [shelves, setShelves] = createSignal<readonly Shelf[]>([]);
  const [making, setMaking] = createSignal(false);
  // By channel, or channel and saved site.
  const made = new Map<string, { signature: string; shelf: Shelf }>();
  let running: AbortController | undefined;
  let waiting: ReturnType<typeof setTimeout> | undefined;

  const read: ReadPage = async ({ channel, item }: PagePlace) => (channel === undefined ? null : references!.read(channel, item));

  async function shelfOf(channel: number, site: string | null, items: readonly ReferenceItem[], signal: AbortSignal): Promise<Shelf> {
    const key = `${channel}/${site ?? ""}`, signature = signatureOf(items);
    const known = made.get(key);
    if (known?.signature === signature) return known.shelf;
    const shelf = await makeShelf(items.map(({ id }) => ({ channel, item: id })), read, site === null ? "channel" : "site", signal);
    made.set(key, { signature, shelf });
    return shelf;
  }

  const cancel = () => {
    clearTimeout(waiting);
    running?.abort();
    running = undefined;
  };
  const stop = () => {
    cancel();
    setMaking(false);
  };

  async function make() {
    cancel();
    const { signal } = (running = new AbortController());
    const channels = untrack(linked), found: Shelf[] = [];
    let missed = false;
    const add = async (channel: number, site: string | null, items: readonly ReferenceItem[]) => {
      const pages = items.filter((item) => item.text);
      if (!pages.length) return;
      const shelf = await shelfOf(channel, site, pages, signal);
      if (shelf.pages.length) found.push(shelf);
    };
    const listed = (channel: number, inside?: string) => references!.list(channel, inside).catch(() => {
      missed = true;
      return [];
    });
    setMaking(true);
    try {
      for (const channel of channels) {
        const items = await listed(channel);
        await add(channel, null, items);
        for (const { id } of items.filter((item) => item.more)) await add(channel, id, await listed(channel, id));
        signal.throwIfAborted();
        // What there is so far is of use while the rest is read.
        setShelves([...found, ...untrack(shelves).filter((shelf) => !found.includes(shelf) && channels.includes(shelf.pages[0].channel!))]);
      }
      batch(() => {
        setShelves(found);
        setMaking(false);
      });
      if (missed) waiting = setTimeout(() => void make(), retryMs);
    } catch (e) {
      if (!signal.aborted) throw e;
    } finally {
      if (!signal.aborted) setMaking(false);
    }
  }

  createEffect(on([enabled, linked], ([shown, channels]) => {
    if (!shown || !references) return stop();
    for (const key of made.keys()) if (!channels.includes(Number.parseInt(key, 10))) made.delete(key);
    void make();
    for (const channel of channels) onCleanup(references.watch(channel, () => {
      // Its own pages may have changed without changing in size.
      made.delete(`${channel}/`);
      clearTimeout(waiting);
      waiting = setTimeout(() => void make(), writtenMs);
    }));
  }));
  onCleanup(stop);

  return { shelves, making, read };
}
