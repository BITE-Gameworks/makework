// Saved sites that are being read: the last few stay open for a while, as whoever reads one page usually reads others next.
import type { SiteArchive } from "./clone/archive";

const mostOpen = 3;
const keptMs = 5 * 60_000;
// The one asked for last is at the end.
const open = new Map<string, Promise<SiteArchive | null>>();
let closing: ReturnType<typeof setTimeout> | undefined;

async function read(ref: string, content: (ref: string) => Promise<Blob | null>): Promise<SiteArchive | null> {
  const blob = await content(ref);
  if (!blob) return null;
  const { SiteArchive } = await import("./clone/archive");
  return SiteArchive.open(blob);
}

// `ref`: the site's archive (SavedSite). Null when its content can't be had now.
export async function openSite(ref: string, content: (ref: string) => Promise<Blob | null>): Promise<SiteArchive | null> {
  const site = open.get(ref) ?? read(ref, content);
  open.delete(ref);
  open.set(ref, site);
  if (open.size > mostOpen) open.delete(open.keys().next().value!);
  clearTimeout(closing);
  closing = setTimeout(() => open.clear(), keptMs);
  const opened = await site.catch((e) => {
    open.delete(ref);
    throw e;
  });
  if (!opened) open.delete(ref);
  return opened;
}
