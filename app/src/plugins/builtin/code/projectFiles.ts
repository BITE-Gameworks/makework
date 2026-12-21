// The files the code view's TypeScript reads (typescript/client.ts): the run folder on desktop, where installed
// packages are too, and the channel's own files elsewhere, with names spelled as the run folder spells them.
import { desktop } from "../../../core/desktop";
import { contentBlob, hasContent, refHash } from "../../../core/content";
import { safeName } from "../../../core/fileNames";
import type { CodeFile } from "./data";
import type { CodeTree } from "./tree";
import type { ProjectFiles } from "./typescript/client";

// A file TypeScript may read, in bytes (the run folder's own limit is in electron/codeTools.js).
const readLimit = 8 * 1024 * 1024;
// Folders a deep listing names but doesn't go into, as TypeScript's "include" leaves them out.
const skipped = new Set([".git", "node_modules"]);

export const diskFiles = (workspaceId: string, channelId: number): ProjectFiles => ({
  load: (request) => desktop!.code!.load(workspaceId, channelId, request),
});

// The channel's files, read as they are now; `changed` names the files and folders read before that changed since.
export function treeFiles(tree: CodeTree): ProjectFiles & { changed(): string[][] } {
  const nameOf = (file: CodeFile) => safeName(file.name);
  // What was read, by path: a file's content, a folder's names.
  const files = new Map<string, string>();
  const folders = new Map<string, string>();
  const namesOf = (children: CodeFile[]) => children.map((child) => `${child.kind}:${nameOf(child)}`).join("/");
  const at = (segments: string[]) => {
    let found: CodeFile | undefined;
    for (const segment of segments) {
      if (found && found.kind !== "folder") return undefined;
      found = tree.children(found?.id ?? null).find((file) => nameOf(file) === segment);
      if (!found) return undefined;
    }
    return found;
  };
  // The entry at a path, loading the folders on the way; null for the channel's root.
  const find = async (segments: string[]): Promise<CodeFile | null | undefined> => {
    let parent = null as CodeFile | null;
    for (const segment of segments) {
      if (parent && parent.kind !== "folder") return undefined;
      await tree.ensure(parent?.id ?? null);
      const next: CodeFile | undefined = tree.children(parent?.id ?? null).find((file) => nameOf(file) === segment);
      if (!next) return undefined;
      parent = next;
    }
    return parent;
  };
  const list = async (segments: string[]) => {
    const folder = await find(segments);
    if (folder === undefined || (folder && folder.kind !== "folder")) return null;
    await tree.ensure(folder?.id ?? null);
    const children = tree.children(folder?.id ?? null);
    folders.set(segments.join("/"), namesOf(children));
    return children.map((child) => ({ name: nameOf(child), dir: child.kind === "folder" }));
  };
  const read = async (segments: string[]) => {
    const file = await find(segments);
    if (!file || file.kind !== "file" || file.size > readLimit) return null;
    files.set(segments.join("/"), file.hash ?? "");
    const hash = refHash(file.hash);
    if (!file.hash) return "";
    if (hash && !(await hasContent(hash))) return null;
    return (await contentBlob(file.hash, "text/plain")).text().catch(() => null);
  };
  return {
    async load(request) {
      const lists: Record<string, { name: string; dir: boolean }[] | null> = {};
      const texts: Record<string, string | null> = {};
      for (const segments of request.list) lists[segments.join("/")] = await list(segments);
      for (const segments of request.deep) {
        const walk = async (parts: string[]) => {
          const entries = await list(parts);
          lists[parts.join("/")] = entries;
          for (const entry of entries ?? []) if (entry.dir && !skipped.has(entry.name)) await walk([...parts, entry.name]);
        };
        await walk(segments);
      }
      for (const segments of request.read) texts[segments.join("/")] = await read(segments).catch(() => null);
      return { lists, files: texts };
    },
    changed() {
      const result: string[][] = [];
      for (const [key, hash] of files) {
        const file = at(key.split("/"));
        if (file?.kind === "file" && (file.hash ?? "") === hash) continue;
        files.delete(key);
        result.push(key.split("/"));
      }
      for (const [key, names] of folders) {
        const segments = key ? key.split("/") : [];
        const folder = at(segments);
        const children = folder === undefined && segments.length ? null : tree.children(folder?.id ?? null);
        if (children && namesOf(children) === names) continue;
        folders.delete(key);
        result.push(segments);
      }
      return result;
    },
  };
}
