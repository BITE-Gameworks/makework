// Copies a shared file, or a folder with everything in it, inside a code channel.
import type { PluginClient } from "../../../api/client";
import { addFile, addFolder, freeCopyName, getFiles, listChildren, removeFiles, type CodeFile } from "./data";

const parallel = 4;

// Resolves with the id of the copy in `parent`. Copies share the content that is saved, so `settle` first saves the
// text of the files among these that are still being edited.
export async function copyEntry(
  api: PluginClient, channelId: number, from: CodeFile, parent: number | null, settle: (ids: number[]) => Promise<void>,
): Promise<number> {
  // Everything is listed before anything is added, so a copy never meets itself.
  const inside: CodeFile[] = [];
  const list = async (folder: number) => {
    for (const file of await listChildren(api, channelId, folder)) {
      inside.push(file);
      if (file.kind === "folder") await list(file.id);
    }
  };
  if (from.kind === "folder") await list(from.id);
  await settle([from, ...inside].filter((file) => file.kind === "file").map((file) => file.id));
  const now = new Map((await getFiles(api, channelId, [from.id, ...inside.map((file) => file.id)])).map((file) => [file.id, file]));
  const top = now.get(from.id);
  if (!top) throw new Error(`"${from.name}" isn't there any more.`);

  const add = async (file: CodeFile, into: number | null, name: string) => (file.kind === "folder"
    ? await addFolder(api, channelId, into, name)
    : await addFile(api, channelId, into, name, file.hash ?? undefined, file.size, file.language ?? undefined)).id;
  const id = await add(top, parent, freeCopyName(top, (await listChildren(api, channelId, parent)).map((file) => file.name)));
  try {
    // Folders first, outermost first; what was deleted meanwhile is left out with everything in it.
    const copies = new Map([[from.id, id]]);
    const copyOf = (file: CodeFile) => (now.has(file.id) ? copies.get(file.parentId!) : undefined);
    for (const file of inside) {
      const into = file.kind === "folder" ? copyOf(file) : undefined;
      if (into !== undefined) copies.set(file.id, await add(now.get(file.id)!, into, file.name));
    }
    const files = inside.filter((file) => file.kind === "file" && copyOf(file) !== undefined);
    const worker = async () => {
      for (let file = files.shift(); file; file = files.shift()) await add(now.get(file.id)!, copyOf(file)!, file.name);
    };
    // Settled, so no file is still on its way into a folder taken away again.
    const ends = await Promise.allSettled(Array.from({ length: Math.min(parallel, files.length) }, worker));
    const failed = ends.find((end) => end.status === "rejected");
    if (failed) throw failed.reason;
  } catch (error) {
    // Half a folder would look like a whole one.
    await removeFiles(api, [id]);
    throw error;
  }
  return id;
}
