// Public web pages and images through the desktop app (ChannelContext.webPages), for channel views and share targets.
// Missing in the web app: a browser can't read other sites.
import { desktop } from "../core/desktop";
import type { ChannelContext } from "./types";

// The desktop side's own message, without Electron's "Error invoking remote method ..." around it.
const bridged = <T,>(call: Promise<T>): Promise<T> =>
  call.catch((e: unknown) => {
    throw new Error(String(e instanceof Error ? e.message : e).replace(/^Error invoking remote method '[^']*': (Error: )?/, ""));
  });

const web = desktop?.web;

export const webPages: ChannelContext["webPages"] = web && {
  html: (url, options) => bridged(options?.rendered ? web.render(url) : web.page(url)),
  image: async (url) => {
    const { type, bytes } = await bridged(web.image(url));
    return new Blob([bytes as BlobPart], { type });
  },
  open: async (url) => {
    const token = await bridged(web.openPage(url));
    return {
      isOpen: () => web.pageOpen(token),
      take: () => bridged(web.takePage(token)),
      close: () => void web.closePage(token),
    };
  },
};
