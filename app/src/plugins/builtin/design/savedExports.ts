// Exports saved as files in their design channel: made now, stored as content and named in the layer's export
// settings, so every member gets them and the readable folder shows them in exports/.
import type { SavedExport, StoredFile } from "../canvas/export";
import { atlasFiles, exportFile, type SvgSource } from "./export";
import type { DesignNode, ExportSetting } from "./model";

export const exportsFolder = "exports";

// Copies a file into the content store and gives its mwc: url (ChannelFiles.store).
export type StoreFile = (file: File) => Promise<{ url: string }>;

async function store(file: { name: string; blob: Blob }, storeFile: StoreFile): Promise<StoredFile> {
  const { url } = await storeFile(new File([file.blob], file.name, { type: file.blob.type }));
  return { url, name: file.name, size: file.blob.size };
}

export async function saveExport(src: SvgSource, id: number, setting: ExportSetting, storeFile: StoreFile): Promise<SavedExport> {
  const file = await exportFile(src, id, setting);
  const [data] = atlasFiles(src, id, [{ name: file.name, setting }]);
  return { ...(await store(file, storeFile)), data: data ? await store(data, storeFile) : null };
}

const picked = (i: number, indexes?: number[]) => !indexes || indexes.includes(i);

// The layer's export settings with those at `indexes` (all when left out) saved as files now.
export async function withSavedFiles(src: SvgSource, node: DesignNode, storeFile: StoreFile, indexes?: number[]): Promise<ExportSetting[]> {
  const out: ExportSetting[] = [];
  for (const [i, setting] of node.props.exports.entries())
    out.push(picked(i, indexes) ? { ...setting, file: await saveExport(src, node.id, setting, storeFile) } : setting);
  return out;
}

export const withoutFiles = (exports: ExportSetting[], indexes?: number[]): ExportSetting[] =>
  exports.map((setting, i) => (picked(i, indexes) ? { ...setting, file: null } : setting));

// The files a layer's saved exports put on disk, each keyed so its name stays the same.
export function savedFiles(node: DesignNode): { key: string; file: StoredFile }[] {
  return node.props.exports.flatMap((setting, i) => [
    ...(setting.file ? [{ key: `export:${node.id}:${i}`, file: setting.file }] : []),
    ...(setting.file?.data ? [{ key: `export-data:${node.id}:${i}`, file: setting.file.data }] : []),
  ]);
}
