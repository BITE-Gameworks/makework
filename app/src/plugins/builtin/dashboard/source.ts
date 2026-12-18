import { createEffect, createSignal, onCleanup, untrack, type Accessor } from "solid-js";
import type { ChannelContext, DatasetCategories } from "../../types";
import { feedUrl, records, selectPath, snapshot, type Source } from "./model";

export interface Reading {
  raw: unknown;
  categories?: DatasetCategories;
  unfiltered?: ReturnType<typeof records>;
  rows: ReturnType<typeof records>;
  updated: Date;
}
const connectedStore = "makework-dashboard-connected";
function connectedKeys(): string[] {
  try {
    const keys: unknown = JSON.parse(localStorage.getItem(connectedStore) || "[]");
    return Array.isArray(keys) ? keys.filter((k) => typeof k === "string") : [];
  } catch { return []; }
}

// Live feeds without a credential this device connected to before connect again on their own.
export const wasConnected = (key: string) => connectedKeys().includes(key);
export function rememberConnected(key: string, connected: boolean) {
  const keys = connectedKeys().filter((k) => k !== key);
  if (connected) keys.push(key);
  try { localStorage.setItem(connectedStore, JSON.stringify(keys)); } catch { /* storage full or blocked */ }
}

// The last result of a live feed, kept in the workspace for members who can't fetch it themselves.
export interface SharedReading { raw: unknown; updated: Date }

function sharedReading(kept: SharedReading | undefined, s: Source): Reading | undefined {
  if (!kept) return;
  try {
    const selected = selectPath(kept.raw, s.path);
    return { raw: selected, rows: records(selected), updated: kept.updated };
  } catch { return; }
}

export const reason = (error: unknown) => error instanceof Error ? error.message : "Could not load data.";

export function createReading(ctx: Pick<ChannelContext, "active" | "datasets">, source: Accessor<Source>, allowed: (url: string) => boolean | string,
  shared?: { last: Accessor<SharedReading | undefined>; keep: (raw: unknown, updated: Date) => void }) {
  const [data, setData] = createSignal<Reading>();
  const [error, setError] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [version, reload] = createSignal(0);
  const refresh = () => reload((v) => v + 1);
  createEffect(() => {
    version();
    const s = { ...source() };
    const credential = s.kind === "Live JSON" ? allowed(s.text) : false;
    const fetching = s.kind !== "Live JSON" || !!credential && (s.auth === "None" || typeof credential === "string");
    // Until this device fetches, the shared result shows and follows its updates.
    const last = s.kind !== "Live JSON" ? undefined : fetching ? untrack(() => shared?.last()) : shared?.last();
    setData(sharedReading(last, s));
    setError("");
    setBusy(false);
    if (!ctx.active() || !fetching) return;
    const datasets = ctx.datasets;
    if (s.kind === "Channel" && !datasets?.list().some((d) => d.channelId === s.channelId && d.key === s.key)) {
      setError("Source channel unavailable. Check your access or edit the source.");
      return;
    }
    let disposed = false;
    let request = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let controller: AbortController | undefined;
    const load = async () => {
      const id = ++request;
      setBusy(true);
      try {
        let raw: unknown;
        let categories: DatasetCategories | undefined;
        if (s.kind === "Channel") raw = await datasets!.read(s.channelId, s.key, (values) => { categories = values; });
        else if (s.kind === "Live JSON") {
          controller = new AbortController();
          const headers = new Headers();
          if (s.auth === "Bearer") headers.set("Authorization", "Bearer " + credential);
          if (s.auth === "X-API-Key") headers.set("X-API-Key", String(credential));
          const response = await fetch(feedUrl(s.text), {
            headers,
            credentials: "omit", redirect: "error", referrerPolicy: "no-referrer", cache: "no-store",
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]),
          });
          if (!response.ok) throw new Error("HTTP " + response.status);
          raw = await response.json();
        } else raw = snapshot(s);
        if (disposed || id !== request) return;
        const selected = selectPath(raw, s.path);
        const updated = new Date();
        setData({ raw: selected, categories, rows: records(selected), updated });
        if (s.kind === "Live JSON") shared?.keep(raw, updated);
        setError("");
      } catch (e) {
        if (!disposed && id === request) setError(reason(e));
      } finally {
        if (!disposed && id === request) {
          setBusy(false);
          if (s.kind === "Live JSON") timer = setTimeout(load, s.seconds * 1000);
        }
      }
    };
    const stop = s.kind === "Channel" ? datasets?.watch(s.channelId, () => {
      clearTimeout(timer);
      timer = setTimeout(load, 150);
    }) : undefined;
    void load();
    onCleanup(() => {
      disposed = true;
      controller?.abort();
      clearTimeout(timer);
      stop?.();
    });
  });
  return { data, busy, error, refresh };
}
export type Feed = ReturnType<typeof createReading>;
