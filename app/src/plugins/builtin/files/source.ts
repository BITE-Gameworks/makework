// A Files channel's files, for the channels that use them (ChannelContext.sources).
import type { FileSource } from "../../types";
import { folderUploadPlace, namesIn, toEntry, uploadTree, type Entry } from "./data";

export const filesSource: FileSource = {
  linkKind: "file",
  async list({ api, channel }) {
    const rows = await api.read("files_entries", { channel_id: channel.id });
    const entries = new Map(rows.filter((r) => r.deleted !== true).map((r) => [Number(r.id), toEntry(r)]));
    // What is in a deleted folder is gone too.
    const shown = new Map<number, boolean>();
    const isShown = (e: Entry): boolean => {
      const known = shown.get(e.id);
      if (known !== undefined) return known;
      const parent = e.parentId === null ? null : entries.get(e.parentId);
      const result = parent === null || (!!parent && isShown(parent));
      shown.set(e.id, result);
      return result;
    };
    return [...entries.values()].filter((e) => isShown(e) && (e.kind === "folder" || e.url))
      .map(({ id, parentId, kind, name, mime, size, url }) => ({ id, parentId, kind, name, mime, size, url: url ?? "" }));
  },
  async add({ api, channel, workspace }, file) {
    const place = folderUploadPlace(workspace.id, channel.id, null);
    const [id] = await uploadTree(api, place, channel.id, null, { name: "", files: [file], folders: [] }, await namesIn(api, channel.id, null));
    return id ?? null;
  },
};
