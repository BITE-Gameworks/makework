// Any channel's export as a PNG: from its provider's file when it makes one, otherwise drawn from its preview.
import { exportProviderFor } from "../plugins/registry";
import { elementPng } from "../ui/rasterize";
import { linkContext, parseLink } from "./links";
import { findChannel } from "./workspaces";

// How long a preview may take to show its pictures before it is drawn anyway.
const settleWait = 5000;

async function settled(element: HTMLElement) {
  const until = Date.now() + settleWait;
  for (;;) {
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    const images = [...element.querySelectorAll("img")];
    const loading = images.some((img) => !img.complete || !img.getAttribute("src")) || element.querySelector(".skeleton-view");
    if (!loading || Date.now() > until) break;
    await new Promise((done) => setTimeout(done, 100));
  }
  await Promise.all([...element.querySelectorAll("img")].map((img) => img.decode().catch(() => {})));
}

// How many pixels a drawn preview gets per CSS pixel, so it stays sharp when scaled up.
const drawScale = 3;

// The picture, and how many of its pixels make one at the size it shows in chat.
// The lines each piece of text takes, in order.
function lineCounts(element: HTMLElement): number[] {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  const counts: number[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.textContent?.trim()) continue;
    range.selectNodeContents(node);
    counts.push(new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size);
  }
  return counts;
}

// Narrows a preview drawn at the full embed width to what its content needs, so the picture has no empty space at the
// side: the narrowest width at which no text takes more lines than it did at full width.
function fitWidth(element: HTMLElement) {
  const full = element.getBoundingClientRect().width;
  const before = lineCounts(element);
  // Reading the text's lines lays the page out again at once.
  const fits = (width: number) => {
    element.style.width = `${width}px`;
    element.style.maxWidth = "none";
    const after = lineCounts(element);
    return after.every((n, i) => n <= before[i]);
  };
  let low = 1;
  let high = Math.ceil(full);
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if (fits(middle)) high = middle;
    else low = middle;
  }
  // A few pixels spare: the picture may draw text a hair wider.
  fits(Math.min(Math.ceil(full), high + 4));
}

export async function exportImage(url: string): Promise<{ blob: Blob; scale: number }> {
  const ref = parseLink(url);
  const channel = ref && findChannel(ref.workspaceId, ref.channelId);
  if (!ref || !channel || ref.target?.kind !== "export") throw new Error("That export is hidden or unavailable.");
  const provider = exportProviderFor(channel.type);
  if (!provider) throw new Error("That export is hidden or unavailable.");
  const context = linkContext(ref.workspaceId, channel);
  const id = ref.target.id;
  const info = (await provider.list(context)).find((item) => String(item.id) === String(id));
  if (!info) throw new Error("That export no longer exists.");
  if (provider.file && info.kinds.includes("image")) {
    const made = await provider.file(id, "png", context).catch(() => null);
    if (made) return { blob: made.blob, scale: 1 };
  }
  // Drawn off screen at the width embeds get in chat (ExportEmbed.css).
  const host = document.createElement("div");
  host.className = "mw-export-raster";
  host.style.cssText = "position: fixed; left: -100000px; top: 0; width: 32rem; pointer-events: none;";
  document.body.append(host);
  let stop: void | (() => void) = undefined;
  try {
    stop = await provider.render(id, info.kinds.includes("image") ? "image" : info.kinds[0], context, host);
    await settled(host);
    const drawn = (host.firstElementChild as HTMLElement | null) ?? host;
    fitWidth(drawn);
    return { blob: await elementPng(drawn, drawScale), scale: drawScale };
  } finally {
    if (typeof stop === "function") stop();
    host.remove();
  }
}
