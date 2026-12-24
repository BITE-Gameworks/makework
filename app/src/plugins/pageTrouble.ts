// Why a web page can't be shown (ChannelContext.showPage), for whoever opened it.
import type { PageTrouble } from "../core/pageStream";
import { hostName } from "../core/text";

// `loader`: what loads the page.
export function troubleText(trouble: PageTrouble, url: string, loader: string): string {
  const site = hostName(url);
  switch (trouble) {
    case "refused": return `${site} can't be found, or isn't a public website.`;
    case "unreachable": return `The page didn't load: ${site} doesn't answer, or ${loader} is offline.`;
    case "certificate": return `${site} couldn't prove it is the real one (its certificate isn't valid), so the page wasn't opened.`;
    case "file": return "This link is a file to save, not a page.";
    case "crashed": return "The page stopped working.";
  }
}
