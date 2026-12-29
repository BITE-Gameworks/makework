// What bookmarks channels take from other channels ("Send to..."): links and text become bookmarks and notes, a page
// becomes a bookmark with its preview and a saved copy, as it was shown.
import type { ShareTarget } from "../../types";
import { addLink, addNote, setPreview, setSaved } from "./data";
import { linkFrom, live, tables } from "./model";
import { previewOf, saveCopy } from "./page";

export const bookmarksShare: ShareTarget = {
  accepts: ["link", "page", "text"],
  label: "Save to bookmarks",
  async receive(item, context) {
    if (item.kind === "files") throw new Error("Bookmarks don't take files this way.");
    const { api, channel } = context;
    const where = `#${channel.name}`;
    const link = item.kind === "text" ? linkFrom(item.text) : linkFrom(item.url);
    if (item.kind === "text" && !link) {
      await addNote(api, channel.id, item.text, item.title);
      return `Kept the note in ${where}.`;
    }
    if (!link) throw new Error("That isn't a web address.");
    const existing = (await api.read(tables.items, { channel_id: channel.id })).find((r) => live(r) && r.url === link);
    if (existing && item.kind !== "page") return `It's already in ${where}.`;
    const id = existing ? Number(existing.id) : (await addLink(api, channel.id, link, { title: item.title })).id;
    if (item.kind !== "page") return `Saved to ${where}.`;
    // A page from another channel needs the desktop app for its pictures; without it the bookmark waits for a preview.
    if (!context.webPages || !context.files) return `Saved the link to ${where}.`;
    const page = { url: item.url, html: item.html };
    if (!existing || existing.fetched !== "ok") await setPreview(api, id, await previewOf(context, page));
    await setSaved(api, id, await saveCopy(context, page));
    return `Saved the page to ${where}.`;
  },
};
