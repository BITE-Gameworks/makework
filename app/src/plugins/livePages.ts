// Live web pages for channel views (ChannelContext.showPage): in the desktop app the page itself, elsewhere pictures of it
// from an AI Node.
import { desktop } from "../core/desktop";
import { desktopPages } from "./desktopPages";
import "./livePages.css";
import { streamedPages } from "./streamedPages";
import type { ChannelContext } from "./types";

// `active`: whether the view is shown (reactive). Ends with the component that calls it.
export function livePages(workspaceId: string, active: () => boolean): NonNullable<ChannelContext["showPage"]> {
  const own = desktop?.privatePages;
  return own ? desktopPages(own, active) : streamedPages(workspaceId, active);
}
