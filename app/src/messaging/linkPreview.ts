import { webPages } from "../plugins/webPages";
import { trimEnd } from "../core/text";
import { videoEmbeds } from "./embeds";

// A linked page's own description of itself (Open Graph), read through the desktop app. The web app can't read
// other sites, so it shows none. Asked once per link per session.
export interface LinkPreview {
  url: string;
  site: string;
  title: string;
  description: string;
  // A blob URL of the page's picture, read through the desktop app too.
  image: string | null;
}

const maxPreviews = 3;
const maxDescription = 300;
const previews = new Map<string, Promise<LinkPreview | null>>();

// Web links in a message that get a preview: not videos (they have a player) and not MakeWork links.
export function previewLinks(body: string): string[] {
  const videos = new Set(videoEmbeds(body).map((v) => v.url));
  const found: string[] = [];
  for (const [raw] of body.matchAll(/https?:\/\/[^\s<>()[\]]+/g)) {
    const url = trimEnd(raw, ".,!?;:'\"");
    if (!videos.has(url) && !found.includes(url)) found.push(url);
    if (found.length === maxPreviews) break;
  }
  return found;
}

export const canPreviewLinks = () => !!webPages;

export function linkPreview(url: string): Promise<LinkPreview | null> {
  let preview = previews.get(url);
  if (!preview) {
    preview = readPreview(url).catch(() => null);
    previews.set(url, preview);
  }
  return preview;
}

async function readPreview(url: string): Promise<LinkPreview | null> {
  if (!webPages) return null;
  const doc = new DOMParser().parseFromString((await webPages.html(url)).html, "text/html");
  const meta = (...names: string[]) => {
    for (const name of names) {
      const value = doc.querySelector(`meta[property="${name}"], meta[name="${name}"]`)?.getAttribute("content")?.trim();
      if (value) return value;
    }
    return "";
  };
  const title = plain(meta("og:title", "twitter:title") || doc.title);
  if (!title) return null;
  const imageAddress = absolute(meta("og:image", "og:image:url", "twitter:image", "twitter:image:src"), url);
  const image = imageAddress ? await webPages.image(imageAddress).then((b) => URL.createObjectURL(b), () => null) : null;
  const description = plain(meta("og:description", "twitter:description", "description"));
  return {
    url, title, image,
    site: plain(meta("og:site_name")) || new URL(url).hostname.replace(/^www\./, ""),
    description: description.length > maxDescription ? `${description.slice(0, maxDescription - 3)}...` : description,
  };
}

// Text only: some sites put HTML (even escaped) in their descriptions.
function plain(text: string): string {
  const once = new DOMParser().parseFromString(text, "text/html").body.textContent ?? "";
  const twice = /<[a-z][^>]*>/i.test(once) ? new DOMParser().parseFromString(once, "text/html").body.textContent ?? "" : once;
  return twice.replace(/\s+/g, " ").trim();
}

function absolute(address: string, base: string): string {
  if (!address) return "";
  try {
    const url = new URL(address, base);
    return /^https?:$/.test(url.protocol) ? url.href : "";
  } catch {
    return "";
  }
}
