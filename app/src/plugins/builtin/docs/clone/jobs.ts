// Clones on their way, by channel. They run outside the view that started them, so going to another channel doesn't stop
// them; closing the app does.
import { createSignal } from "solid-js";
import { userMessage, type PluginClient } from "../../../../api/client";
import type { ChannelContext } from "../../../types";
import { addSite, replaceSite } from "../sites";
import { cloneSite, type ClonedSite, type CloneOptions, type Look, type WebPages } from "./clone";

export interface CloneJob {
  id: number;
  // "<workspace>:<channel>".
  place: string;
  title: string;
  // The site it makes anew.
  replaces?: number;
  taken: number;
  known: number;
  state: "running" | "done" | "failed";
  // What went wrong, or what was left out.
  message: string;
  // The site it made.
  siteId?: number;
  stop(): void;
}

const [jobs, setJobs] = createSignal<CloneJob[]>([]);
let lastId = 0;

export const jobsIn = (place: string) => jobs().filter((job) => job.place === place);
export const forgetJob = (id: number) => void setJobs((list) => list.filter((job) => job.id !== id));

// Keeps a cloned site in the channel: its archive as content, then its row.
export async function keepSite(api: PluginClient, store: (file: File) => Promise<{ url: string }>, channelId: number, site: ClonedSite,
  options: { replaces?: number; signal?: AbortSignal } = {}): Promise<number> {
  const { replaces, signal } = options;
  signal?.throwIfAborted();
  const { url } = await store(new File([site.archive], "site.zip", { type: "application/zip" }));
  // Stopped while the archive was stored: no row names it, so it goes away by itself.
  signal?.throwIfAborted();
  const archive = { url, size: site.archive.size };
  if (replaces === undefined) return addSite(api, channelId, site, archive);
  await replaceSite(api, replaces, site, archive);
  return replaces;
}

export function startClone(ctx: Pick<ChannelContext, "workspace" | "channel" | "api" | "files"> & { webPages: WebPages }, look: Look | (() => Promise<Look>),
  options: Pick<CloneOptions, "scope" | "limit"> & { title: string; replaces?: number }): Promise<CloneJob> {
  const { api, files, webPages } = ctx;
  const channelId = ctx.channel.id;
  const id = ++lastId;
  const stop = new AbortController();
  const change = (values: Partial<CloneJob>) => setJobs((list) => list.map((job) => (job.id === id ? { ...job, ...values } : job)));
  const job: CloneJob = {
    id, place: `${ctx.workspace.id}:${channelId}`, title: options.title, replaces: options.replaces, taken: 0, known: 0, state: "running", message: "",
    stop() {
      stop.abort();
      forgetJob(id);
    },
  };
  setJobs((list) => [...list, job]);
  return (async () => {
    let end: Partial<CloneJob>;
    try {
      const seen = typeof look === "function" ? await look() : look;
      const site = await cloneSite(webPages, seen, { ...options, signal: stop.signal, onProgress: (taken, known) => change({ taken, known }) });
      const siteId = await keepSite(api, files!.store, channelId, site, { replaces: options.replaces, signal: stop.signal });
      end = { state: "done", siteId, message: site.note, taken: site.pages, title: site.title };
    } catch (e) {
      end = { state: "failed", message: stop.signal.aborted ? "" : userMessage(e) };
    }
    change(end);
    return { ...job, ...end };
  })();
}
