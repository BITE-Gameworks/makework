// Where pictures' images are kept: the workspace's content. Views reach it through the channel's files, so the
// plugin's package works in apps that only install it; agents pass their own (agentSkills.ts).
import { ShownError } from "../../../api/client";
import type { ChannelFiles } from "../../types";
import { readContent } from "../media/content";

export interface PaintContent {
  // The image behind a content ref, or null when it couldn't be fetched.
  read(url: string): Promise<Blob | null>;
  // Keeps the image and returns its content ref.
  store(blob: Blob, name: string): Promise<string>;
}

export function filesContent(files: ChannelFiles | undefined): PaintContent {
  if (!files) throw new Error("This channel has no file storage.");
  return {
    read: (url) => readContent(files, url),
    async store(blob, name) {
      const url = await files.upload(new File([blob], name, { type: blob.type || "image/png" }), async (stored) => stored.url);
      if (!url) throw new ShownError("Saving the image was cancelled.");
      return url;
    },
  };
}
