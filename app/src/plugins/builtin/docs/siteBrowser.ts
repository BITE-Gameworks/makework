// What a docs channel shows of its saved sites: the open site, its page and the pages gone through. The list
// (SiteList) and the page (SiteView) sit in different places of the docs view and share it.
import { createEffect, createMemo, createSignal, on, onCleanup } from "solid-js";
import { userMessage } from "../../../api/client";
import type { ChannelContext } from "../../types";
import { SiteArchive, type SitePage } from "./clone/archive";
import { SiteFrames } from "./clone/frame";
import { pageKey } from "./clone/scope";
import { searchPages } from "./clone/search";
import { createSites, type SavedSite } from "./sites";

export type SiteMode = "saved" | "text" | "live";
// A page gone to, the part of it a link named ("#part"), and how far it was scrolled when left.
export interface Visit { key: string; part: string; scroll: number }
interface Visits { list: Visit[]; at: number }

export interface OpenArchive { ref: string; archive: SiteArchive; frames: SiteFrames }

const noVisits: Visits = { list: [], at: -1 };

export function createSiteBrowser(ctx: ChannelContext) {
  const sites = createSites(ctx.api, ctx.channel.id);
  const [siteId, setSiteId] = createSignal<number | null>(null);
  const site = createMemo<SavedSite | undefined>(() => sites.value.sites.find((s) => s.id === siteId()));
  const [opened, setOpened] = createSignal<OpenArchive | null>(null);
  const [error, setError] = createSignal("");
  const [visits, setVisits] = createSignal<Visits>(noVisits);
  // Where the reader was in each site, for coming back to it.
  const left = new Map<number, Visits>();
  const [mode, setMode] = createSignal<SiteMode>("saved");
  const [query, setQuery] = createSignal("");
  // The page to show once the archive is here.
  let wanted: string | null = null;

  const visit = () => visits().list[visits().at] as Visit | undefined;
  const page = createMemo<SitePage | null>(() => opened()?.archive.pageAt(visit()?.key ?? null) ?? null);

  const go = (key: string, part = "") => setVisits(({ list, at }) =>
    (list[at]?.key === key && list[at].part === part ? { list, at } : { list: [...list.slice(0, at + 1), { key, part, scroll: 0 }], at: at + 1 }));
  const step = (by: number) => setVisits(({ list, at }) => (list[at + by] ? { list, at: at + by } : { list, at }));

  const arrive = (archive: SiteArchive) => {
    const first = archive.pageAt(pageKey(archive.info.url)) ?? archive.info.pages.find((p) => p.key !== undefined);
    const key = wanted !== null && archive.pageAt(wanted) ? wanted : visit() ? null : first?.key ?? null;
    wanted = null;
    if (key !== null) go(key);
  };

  // The archive is on this device: reactive, so the site opens once it arrived.
  const here = createMemo(() => {
    const ref = site()?.archive;
    return ref ? { ref, here: !!ctx.files?.src(ref) } : null;
  }, null, { equals: (a, b) => a?.ref === b?.ref && a?.here === b?.here });
  createEffect(on(here, (from) => {
    setError("");
    if (!from?.here) return void setOpened(null);
    let gone = false;
    let frames: SiteFrames | undefined;
    onCleanup(() => {
      gone = true;
      frames?.dispose();
    });
    void (async () => {
      try {
        const blob = await ctx.files!.blob(from.ref);
        if (gone || !blob) return;
        const archive = await SiteArchive.open(blob);
        if (gone) return;
        frames = new SiteFrames(archive);
        setOpened({ ref: from.ref, archive, frames });
        arrive(archive);
      } catch (e) {
        if (!gone) setError(userMessage(e));
      }
    })();
  }));

  const texts = createMemo(() => (query().trim() ? opened()?.archive.texts() ?? null : null), null, {
    // Read once per search, not for every letter.
    equals: (a, b) => (a === null) === (b === null) && a?.size === b?.size,
  });
  const hits = createMemo(() => {
    const archive = opened()?.archive;
    const read = texts();
    return archive && read ? searchPages(archive.info.pages, read, query()) : null;
  });

  const close = () => {
    const id = siteId();
    if (id !== null) left.set(id, visits());
    setSiteId(null);
    setVisits(noVisits);
    setQuery("");
  };

  return {
    sites, site, siteId, opened, error, visit, page, mode, setMode, query, setQuery, hits, go, close,
    // Nothing to read yet: the archive is still on its way to this device.
    waiting: () => !!site() && !opened() && !error(),
    canGoBack: () => visits().at > 0,
    canGoForward: () => visits().at < visits().list.length - 1,
    back: () => void step(-1),
    forward: () => void step(1),
    open(id: number, key: string | null = null) {
      if (siteId() !== id) {
        close();
        wanted = key;
        setVisits(left.get(id) ?? noVisits);
        setSiteId(id);
      } else if (key !== null) {
        if (opened()) go(key);
        else wanted = key;
      }
    },
    // A link in a page: whether it leads to another page of the site.
    follow(address: string): boolean {
      const found = opened()?.archive.pageAt(pageKey(address));
      if (!found?.key) return false;
      go(found.key, new URL(address).hash);
      return true;
    },
  };
}

export type SiteBrowser = ReturnType<typeof createSiteBrowser>;
