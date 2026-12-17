import { createEffect, createSignal, onCleanup, type Accessor } from "solid-js";
import type { ChannelContext, DatasetCategories } from "../../types";
import { feedUrl, records, selectPath, snapshot, type Source } from "./model";

export interface Reading {
  raw: unknown;
  categories?: DatasetCategories;
  unfiltered?: ReturnType<typeof records>;
  rows: ReturnType<typeof records>;
  updated: Date;
}
export const reason = (error: unknown) => error instanceof Error ? error.message : "Could not load data.";

export function createReading(ctx: Pick<ChannelContext, "active" | "datasets">, source: Accessor<Source>, allowed: (url: string) => boolean | string) {
  const [data, setData] = createSignal<Reading>();
  const [error, setError] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [version, reload] = createSignal(0);
  const refresh = () => reload((v) => v + 1);
  createEffect(() => {
    version();
    setData(undefined);
    setError("");
    setBusy(false);
    if (!ctx.active()) return;
    const s = { ...source() };
    const credential = s.kind === "Live JSON" ? allowed(s.text) : false;
    if (s.kind === "Live JSON" && (!credential || (s.auth !== "None" && typeof credential !== "string"))) return;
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
        setData({ raw: selected, categories, rows: records(selected), updated: new Date() });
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
