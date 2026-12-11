// A paint channel on disk: every picture as an image of how it looks (a PNG saved a little after painting stops, or
// the image it was made from until then), in folders like the channel's. Images added to the folder become new pictures there.
import { addFolder, addProject, tables } from "./data";
import { mimeOfName, withExtension } from "../../../core/fileNames";
import type { JsonRow } from "../../../system/data";
import type { DiskContext, DiskEntry, DiskLayout } from "../../types";
import { importedSize } from "./model";

const alive = (row: JsonRow) => row.deleted !== true;

// The folders and pictures with their paths, the same on every call.
function layout({ rows, name, kept, fileExtension }: DiskContext) {
  const files = rows("paint", tables.files).filter(alive);
  const byId = new Map(files.map((f) => [f.id, f]));
  const paths = new Map<number, string[]>();
  const pathOf = (f: JsonRow): string[] => {
    const known = paths.get(f.id);
    if (known) return known;
    const parent = f.parent_id == null ? undefined : byId.get(Number(f.parent_id));
    const folder = parent ? pathOf(parent) : [];
    const hash = kept(f.image);
    const own = name(folder, `file:${f.id}`, f.kind === "folder" ? String(f.name) : withExtension(String(f.name), hash ? fileExtension(hash) : ".png"));
    const path = [...folder, own];
    paths.set(f.id, path);
    return path;
  };
  for (const f of files) pathOf(f);
  return { files, paths };
}

const key = (path: string[]) => path.join("/").toLowerCase();

export const paintDisk: DiskLayout = {
  about: "Every picture as a PNG of how it looks, in folders like the channel's (saved a few seconds after painting stops). Pictures are painted in the app: changes to these files aren't read back, but images added to the folder, or to new folders in it, become new pictures there. To make or change pictures with an image model, or remove a background, use the `makework` MCP server's paint_generate and paint_remove_background tools; design_add_picture and design_animate put a picture in a design and play it as frames.",
  entries(context) {
    const { files, paths } = layout(context);
    const result: DiskEntry[] = [];
    for (const f of files) {
      if (f.kind === "folder") continue;
      const hash = context.kept(f.image);
      if (hash) result.push({ path: paths.get(f.id)!, hash });
    }
    return result;
  },

  async apply(changes, context) {
    const api = context.api("paint");
    const { files, paths } = layout(context);
    const pictures = new Set(files.filter((f) => f.kind !== "folder").map((f) => key(paths.get(f.id)!)));
    const folders = new Map(files.filter((f) => f.kind === "folder").map((f) => [key(paths.get(f.id)!), f.id]));
    for (const change of changes) {
      try {
        const file = change.path[change.path.length - 1];
        const mime = mimeOfName(file);
        if (!change.hash || !mime.startsWith("image/")) continue;
        if (change.kind !== "added" || pictures.has(key(change.path))) {
          context.problem(change, "Pictures are painted in the app; changes to their files on disk aren't read back. Add an image as a new file instead.");
          continue;
        }
        // A folder made on disk becomes a picture folder, with any folders above it.
        let parentId: number | null = null;
        for (let depth = 1; depth < change.path.length; depth++) {
          const at = key(change.path.slice(0, depth));
          const known = folders.get(at);
          if (known !== undefined) parentId = known;
          else {
            if (pictures.has(at)) throw new Error("A picture has that folder's name.");
            parentId = (await addFolder(api, context.channel.id, parentId, change.path[depth - 1])).id;
            folders.set(at, parentId);
          }
        }
        const info = await context.imageInfo(change.hash, mime);
        await addProject(api, context.channel.id, {
          parentId, name: file.replace(/\.[^.]+$/, "") || "Image", ...importedSize(info.width ?? 512, info.height ?? 512),
          background: "", hash: `mwc:${change.hash}`,
        });
        await context.adopt(change);
      } catch (e) {
        context.problem(change, (e as Error).message);
      }
    }
  },
};
