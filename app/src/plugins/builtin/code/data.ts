import type { PluginClient } from "../../../api/client";
import type { ApiValue } from "../../../api/types";
import { copyName } from "../../../core/fileNames";
import { prepareUpload } from "../../../core/files";

export interface CodeFile {
  id: number;
  parentId: number | null;
  kind: "file" | "folder";
  name: string;
  hash: string | null;
  size: number;
  language: string | null;
}

export const toCodeFile = (value: Record<string, ApiValue>): CodeFile => ({
  id: Number(value.id), parentId: value.parent_id == null ? null : Number(value.parent_id),
  kind: value.kind === "folder" ? "folder" : "file", name: String(value.name ?? "Untitled"),
  hash: value.hash == null ? null : String(value.hash), size: Number(value.size ?? 0),
  language: value.language == null ? null : String(value.language),
});

export async function listFiles(api: PluginClient, channelId: number): Promise<CodeFile[]> {
  const { rows } = await api.call<{ rows: Record<string, ApiValue>[] }>("list-files", { channel_id: channelId });
  return rows.map(toCodeFile);
}

// One folder's entries (null for the root); views load a project this way instead of all at once (tree.ts).
export async function listChildren(api: PluginClient, channelId: number, folder: number | null): Promise<CodeFile[]> {
  const { rows } = await api.call<{ rows: Record<string, ApiValue>[] }>("list-children",
    { channel_id: channelId, ...(folder === null ? {} : { parent_ids: JSON.stringify([folder]) }) });
  return rows.map(toCodeFile);
}

// Entries by id that are still there.
export async function getFiles(api: PluginClient, channelId: number, ids: number[]): Promise<CodeFile[]> {
  const { rows } = await api.call<{ rows: Record<string, ApiValue>[] }>("get-files", { channel_id: channelId, ids: JSON.stringify(ids) });
  return rows.filter((row) => row.deleted !== true).map(toCodeFile);
}

export async function findByName(api: PluginClient, channelId: number, text: string, limit: number): Promise<CodeFile[]> {
  const { rows } = await api.call<{ rows: Record<string, ApiValue>[] }>("find-by-name", { channel_id: channelId, text, limit });
  return rows.map(toCodeFile);
}

export const addFile = (api: PluginClient, channelId: number, parentId: number | null, name: string, hash?: string, size?: number, language?: string) =>
  api.call<{ id: number }>("add-file", { channel_id: channelId, parent_id: parentId, name, ...(hash ? { hash, size: size ?? 0 } : {}), ...(language ? { language } : {}) });
export const addFolder = (api: PluginClient, channelId: number, parentId: number | null, name: string) =>
  api.call<{ id: number }>("add-folder", { channel_id: channelId, parent_id: parentId, name });

// `wanted`, or with the lowest number that makes it free ("New file 2"). Names in a folder differ by more than case.
export function freeName(wanted: string, names: string[]): string {
  const taken = new Set(names.map((name) => name.toLowerCase()));
  const dot = wanted.lastIndexOf(".");
  const [stem, ext] = dot > 0 ? [wanted.slice(0, dot), wanted.slice(dot)] : [wanted, ""];
  let name = wanted;
  for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${stem} ${n}${ext}`;
  return name;
}
// The name a copy of `file` gets in a folder with these names.
export function freeCopyName(file: Pick<CodeFile, "name" | "kind">, names: string[]): string {
  const taken = new Set(names.map((name) => name.toLowerCase()));
  let n = 0;
  while (taken.has(copyName(file.name, n, file.kind === "folder").toLowerCase())) n++;
  return copyName(file.name, n, file.kind === "folder");
}

export const removeFiles = (api: PluginClient, ids: number[]) => Promise.all(ids.map((id) => api.call("remove", { file_id: id })));
export const restoreFiles = (api: PluginClient, ids: number[]) => Promise.all(ids.map((id) => api.call("restore", { file_id: id })));
export const renameFile = (api: PluginClient, id: number, name: string) => api.call("rename", { file_id: id, name });
export const moveFile = (api: PluginClient, id: number, parentId: number | null) => api.call("move", { file_id: id, parent_id: parentId });
// Text edits live in the file's updates; its plain copy (`hash`) is what the readable folder, runs and new readers
// start from, so every way of changing the text saves one once the edit is in.
export async function saveTextCopy(api: PluginClient, fileId: number, name: string, text: string, workspaceId: string): Promise<void> {
  await api.call("set-content", { file_id: fileId, ...(await storeText(name, text, workspaceId)) });
}

export async function storeText(name: string, text: string, workspaceId: string): Promise<{ hash: string; size: number }> {
  const blob = new Blob([text], { type: "text/plain" });
  const upload = await prepareUpload(new File([blob], name, { type: "text/plain" }), { workspaceId });
  return { hash: upload.url, size: blob.size };
}

export const setLanguage = (api: PluginClient, id: number, language: string) => api.call("set-content", { file_id: id, language });

export const isTextBlob = async (blob: Blob) => !(await blob.slice(0, 8192).text()).includes("\0");

// The replaced middle of two texts, so applying it keeps edits others made outside that part.
export function textChange(before: string, after: string) {
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let end = 0;
  while (end < before.length - start && end < after.length - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end++;
  return { start, remove: before.length - start - end, insert: after.slice(start, after.length - end) };
}
