import type { ChannelFiles, EditorHandle } from "../../types";
import type { Run } from "./actions";

// Pasted images go into the channel's files and into the text as markdown images; other files are ignored.
export const pasteImages = (files: ChannelFiles | undefined, run: Run, editor: () => EditorHandle | undefined) => (pasted: File[]) => {
  for (const file of pasted.filter((f) => f.type.startsWith("image/"))) {
    void run(async () => {
      if (!files) throw new Error("Images can't be added here.");
      const { url } = await files.store(file);
      editor()?.insertText(`![image](${url})`);
    });
  }
};
