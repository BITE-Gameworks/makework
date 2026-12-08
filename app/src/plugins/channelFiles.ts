import { contentUrl, ensureContent, refHash } from "../core/content";
import { fileFromUrl, openFile, uploadAndPost } from "../core/files";
import type { ChannelFiles } from "./types";

// Files kept in a channel's content: uploads go there, and shown or opened files are fetched from the workspace.
export function channelFiles(workspaceId: string, channelId: number): ChannelFiles {
  const asked = new Set<string>();
  return {
    upload: (file, post) => uploadAndPost(`${workspaceId}:${channelId}`, file, (upload) =>
      post({ url: upload.url, name: file.name, mime: file.type, size: file.size, thumb: upload.thumb })),
    src: (url) => {
      const shown = contentUrl(url);
      const hash = refHash(url);
      if (!shown && hash && !asked.has(hash)) {
        asked.add(hash);
        void ensureContent(workspaceId, hash).finally(() => asked.delete(hash));
      }
      return shown;
    },
    open: (file) => {
      const hash = refHash(file.url);
      if (hash) void ensureContent(workspaceId, hash).then((here) => here && openFile(fileFromUrl(file.name, file.mime, file.size, file.url)));
    },
  };
}
