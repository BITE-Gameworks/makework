// Files made of live work (a timeline's mix, a design's frame) for the channels that use it. One is made when it is
// first used, and again by whoever has the work open once it has changed. Rows of item_id, url and made_from.
import { onCleanup } from "solid-js";
import type { PluginClient } from "../../../api/client";
import type { ChannelContext, ChannelFiles } from "../../types";

export interface RenderPlace { api: PluginClient; files: ChannelFiles; channelId: number; table: string }
export interface Work {
  // Everything that shows in the file; the same text means the same file.
  madeFrom: string;
  render(signal?: AbortSignal): Promise<File>;
}

const refreshDelay = 4000;

async function fingerprint(text: string) {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return [...bytes.slice(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// The kept files by what they are of. A workspace with an older version of the plugin has none.
export async function rendersIn({ api, channelId, table }: Omit<RenderPlace, "files">): Promise<Map<number, { id: number; url: string; madeFrom: string }>> {
  const rows = await api.read(table, { channel_id: channelId }).catch(() => []);
  return new Map(rows.map((r) => [Number(r.item_id), { id: Number(r.id), url: String(r.url ?? ""), madeFrom: String(r.made_from ?? "") }]));
}

// The url of an up to date file of the work.
export async function keepRender(place: RenderPlace, itemId: number, work: Work, signal?: AbortSignal): Promise<string> {
  const have = (await rendersIn(place)).get(itemId);
  const madeFrom = await fingerprint(work.madeFrom);
  if (have?.url && have.madeFrom === madeFrom) return have.url;
  const url = await place.files.upload(await work.render(signal), async (stored) => {
    const values = { url: stored.url, made_from: madeFrom };
    if (have) await place.api.update(place.table, values, { id: have.id });
    else await place.api.insert(place.table, { channel_id: place.channelId, item_id: itemId, ...values });
    return stored.url;
  });
  if (!url) throw new Error("Making the file was cancelled.");
  return url;
}

// Keeps the files other channels use up to date while the work is open here, once nothing changed for `delay` ms. One
// being made is stopped by the next change.
export function refreshRenders(ctx: ChannelContext, table: string, workOf: (itemId: number) => Promise<Work | null>, delay = refreshDelay) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = Promise.resolve();
  const place = { api: ctx.api, files: ctx.files!, channelId: ctx.channel.id, table };
  let stop = new AbortController();
  const refresh = async () => {
    const { signal } = stop;
    for (const itemId of (await rendersIn(place)).keys()) {
      const work = signal.aborted ? null : await workOf(itemId);
      if (work) await keepRender(place, itemId, work, signal);
    }
  };
  const soon = () => {
    clearTimeout(timer);
    stop.abort();
    stop = new AbortController();
    // One that fails is tried again after the next change.
    if (ctx.can("edit_content")) timer = setTimeout(() => { running = running.then(refresh).catch(() => {}); }, delay);
  };
  soon();
  const unfollow = ctx.api.onEvent(soon);
  onCleanup(() => { unfollow(); clearTimeout(timer); stop.abort(); });
}
