import { prepareUpload } from "../../../core/files";
import type { EditorApi } from "../../../editor/RichEditor";
import type { Run } from "./actions";

// Pasted images go into the workspace's files and into the text as markdown images; other files are ignored.
export const pasteImages = (workspaceId: string, run: Run, editor: () => EditorApi | undefined) => (files: File[]) => {
  for (const file of files.filter((f) => f.type.startsWith("image/"))) {
    void run(async () => {
      const upload = await prepareUpload(file, { workspaceId });
      editor()?.insertText(`![image](${upload.url})`);
    });
  }
};
