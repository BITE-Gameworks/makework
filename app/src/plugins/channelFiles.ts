import { contentUrl, ensureContent, refHash, setSynced, storedBlob } from "../core/content";
import { fileFromUrl, openFile, prepareUpload, uploadAndPost } from "../core/files";
import type { ChannelFiles } from "./types";

// Files kept in a channel's content: uploads go there, and shown or opened files are fetched from the workspace.
export function channelFiles(workspaceId: string, channelId: number): ChannelFiles {
  const asked = new Set<string>();
  return {
    upload: (file, post) => uploadAndPost(`${workspaceId}:${channelId}`, file, (upload) =>
      post({ url: upload.url, name: file.name, mime: file.type, size: file.size, thumb: upload.thumb, width: upload.width, height: upload.height })),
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
    blob: async (url) => {
      const hash = refHash(url);
      return hash ? storedBlob(hash).catch(() => null) : null;
    },
    keep: () => setSynced(workspaceId, { kind: "channel", id: channelId }, true),
    store: async (file) => {
      const { url, thumb, width, height } = await prepareUpload(file, { workspaceId });
      return { url, thumb, width, height };
    },
  };
}
