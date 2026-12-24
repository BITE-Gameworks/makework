// The text of a result, for devices that can't show the page itself.
import type { WebPageText } from "../../../core/searchResults";
import type { ChannelSearch } from "../../types";

export interface PageLink { url: string; title: string; snippet?: string }

// `cut`: only the start of the page's text.
export interface PageText { url: string; paragraphs: string[]; cut: boolean }

export const paragraphsOf = (page: WebPageText) => page.text.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);

export async function readText(search: Pick<ChannelSearch, "read">, link: PageLink, signal?: AbortSignal): Promise<PageText> {
  const page = await search.read(link.url, signal);
  const paragraphs = paragraphsOf(page);
  if (!paragraphs.length) throw new Error("The page has no text to show here.");
  return { url: page.url || link.url, paragraphs, cut: page.truncated };
}
