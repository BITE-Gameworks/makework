// Where pictures' images are kept: the workspace's content. Views reach it through the channel's files, so the
// plugin's package works in apps that only install it; agents pass their own (agentSkills.ts).
import { ShownError } from "../../../api/client";
import type { ChannelFiles } from "../../types";

export interface PaintContent {
  // The image behind a content ref, or null when it couldn't be fetched.
  read(url: string): Promise<Blob | null>;
  // Keeps the image and returns its content ref.
  store(blob: Blob, name: string): Promise<string>;
}

const fetchWait = 30_000;
const fetchStep = 200;

export function filesContent(files: ChannelFiles | undefined): PaintContent {
  if (!files) throw new Error("This channel has no file storage.");
  return {
    // Asking for the content's URL fetches it from members who have it; it shows once it is here.
    async read(url) {
      for (let waited = 0; waited < fetchWait; waited += fetchStep) {
        const src = files.src(url);
        if (src) return (await fetch(src)).blob();
        await new Promise((done) => setTimeout(done, fetchStep));
      }
      return null;
    },
    async store(blob, name) {
      const url = await files.upload(new File([blob], name, { type: blob.type || "image/png" }), async (stored) => stored.url);
      if (!url) throw new ShownError("Saving the image was cancelled.");
      return url;
    },
  };
}
