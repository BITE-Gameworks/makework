// Public web pages and images through the desktop app (ChannelContext.webPages), for channel views and share targets.
// Missing in the web app: a browser can't read other sites.
import { bridged, desktop } from "../core/desktop";
import type { ChannelContext } from "./types";

const web = desktop?.web;

export const webPages: ChannelContext["webPages"] = web && {
  html: (url, options) => bridged(options?.rendered ? web.render(url) : web.page(url)),
  image: async (url) => {
    const { type, bytes } = await bridged(web.image(url));
    return new Blob([bytes as BlobPart], { type });
  },
  font: web.font && (async (url) => new Blob([(await bridged(web.font!(url))).bytes as BlobPart])),
  open: async (url) => {
    const token = await bridged(web.openPage(url));
    return {
      isOpen: () => web.pageOpen(token),
      take: () => bridged(web.takePage(token)),
      close: () => void web.closePage(token),
    };
  },
};
