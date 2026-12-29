// What other channels send here ("Send to...") starts a draft: text, a link, or pictures and videos.
import type { ShareTarget } from "../../types";
import { emptyDraft, savePost, type DraftMedia } from "./data";
import { keepMedia } from "./keepMedia";

const postable = (file: File) => /^(image\/(?!svg)|video\/)/.test(file.type);

export const socialsShare: ShareTarget = {
  accepts: ["text", "link", "files"],
  label: "Write a post from it",
  async receive(item, { api, channel, users, files }) {
    const me = users.me();
    if (me === null) throw new Error("Sign in first.");
    const draft = emptyDraft();
    if (item.kind === "files") {
      if (!files) throw new Error("Files can't be kept here.");
      if (!item.files.length || !item.files.every((f) => postable(f.file))) throw new Error("Posts take pictures and videos only.");
      // All are kept before the post is saved, so a failed or cancelled one leaves no half a post.
      const kept: DraftMedia[] = [];
      for (const { file, from } of item.files) {
        const media = await keepMedia(files, file, from);
        if (!media) throw new Error("Cancelled. No draft was saved.");
        kept.push(media);
      }
      draft.media = kept;
      draft.title = item.title ?? "";
    } else if (item.kind === "text") {
      draft.text = item.text;
      draft.title = item.title ?? "";
    } else draft.text = [item.title, item.url].filter(Boolean).join("\n");
    await savePost(api, channel.id, me, draft);
    return `Saved a draft in #${channel.name}. Choose its accounts there.`;
  },
};
