// A paint channel on disk: every picture as an image of how it looks (a PNG saved a little after painting stops, or
// the image it was made from until then), in folders like the channel's. A picture changed in another program is taken
// back, images added to the folder become new pictures, and moved or renamed files move or rename their picture.
import { creditValues } from "./credits";
import { addFolder, addLayer, addProject, moveFile, removeFile, renameFile, resizeFile, setImage, setLayer, tables } from "./data";
import { mimeOfName, suffixedName, withExtension } from "../../../core/fileNames";
import type { PluginClient } from "../../../api/client";
import type { ApiValue } from "../../../api/types";
import type { JsonRow } from "../../../system/data";
import { outputHash } from "../../diskKit";
import type { DiskContext, DiskEntry, DiskLayout } from "../../types";
import { siblingsIn, maskOf } from "./layerTree";
import { importedSize, pixelSize, toFile, toLayer, type PaintFile } from "./model";

type Row = Record<string, ApiValue>;

const alive = (row: JsonRow) => row.deleted !== true;

// The folders and pictures with their paths, the same on every call.
function layout({ rows, name, fileExtension }: DiskContext) {
  const files = rows("paint", tables.files).filter(alive);
  const byId = new Map(files.map((f) => [f.id, f]));
  const paths = new Map<number, string[]>();
  const pathOf = (f: JsonRow): string[] => {
    const known = paths.get(f.id);
    if (known) return known;
    const parent = f.parent_id == null ? undefined : byId.get(Number(f.parent_id));
    const folder = parent ? pathOf(parent) : [];
    const hash = outputHash(f.image);
    const extension = (hash && fileExtension(hash)) || ".png";
    const own = name(folder, `file:${f.id}`, f.kind === "folder" ? String(f.name) : withExtension(String(f.name), extension));
    const path = [...folder, own];
    paths.set(f.id, path);
    return path;
  };
  for (const f of files) pathOf(f);
  return { files, paths };
}

const key = (path: string[]) => path.join("/").toLowerCase();
const nameOf = (file: string) => file.replace(/\.[^.]+$/, "");

// The flattened picture is saved some seconds after painting stops: until then the file on disk is behind the layers.
const paintingMs = 30_000;

// Puts a picture edited in another program in place of what it was made from. A picture of one plain layer gets the
// new pixels there; one with more keeps them all, hidden, under a new layer.
async function takePicture(api: PluginClient, context: DiskContext, file: PaintFile, hash: string, size: { width: number; height: number }) {
  const layers = context.rows("paint", tables.layers).filter((l) => Number(l.file_id) === file.id && alive(l)).map((l) => toLayer(l as Row));
  const shown = siblingsIn(layers, null).filter((l) => l.visible);
  const only = shown.length === 1 && shown[0].kind === "layer" && !shown[0].object && shown[0].opacity === 1 && shown[0].blend === "normal"
    && !shown[0].wasGroup && !maskOf(layers, shown[0].id) ? shown[0] : null;
  const now = pixelSize(file);
  const resized = size.width !== now.w || size.height !== now.h;
  if (resized && (!only || layers.length > 1)) throw new Error("Its size changed, and it has more than one layer: change the size in the app.");
  if (only) {
    const units = resized ? { width: size.width / file.scale, height: size.height / file.scale } : { width: file.width, height: file.height };
    await resizeFile(api, file.id, { ...units, scale: file.scale }, [{ id: only.id, hash }]);
  } else {
    await addLayer(api, file.id, "From disk", Math.max(0, ...layers.map((l) => l.z)) + 1, hash);
    for (const layer of shown) await setLayer(api, layer.id, { visible: false });
  }
  await setImage(api, file.id, hash);
}

export const paintDisk: DiskLayout = {
  about: "Every picture as a PNG of how it looks, in folders like the channel's (saved a few seconds after painting stops). A picture you change here is taken back: it replaces the pixels of a picture with one layer, and comes in as a new layer on top, the others hidden, when there are more. Images added to the folder, or to new folders in it, become new pictures, and moving or renaming a file moves or renames its picture. To make or change pictures with an image model, or remove a background, use the `makework` MCP server's paint_generate and paint_remove_background tools; design_add_picture and design_animate put a picture in a design and play it as frames.",
  entries(context) {
    const { files, paths } = layout(context);
    const result: DiskEntry[] = [];
    for (const f of files) {
      if (f.kind === "folder") continue;
      const hash = outputHash(f.image);
      if (hash) result.push({ path: paths.get(f.id)!, hash });
    }
    return result;
  },

  async apply(changes, context) {
    const api = context.api("paint");
    const { files, paths } = layout(context);
    const pictures = new Map(files.filter((f) => f.kind !== "folder").map((f) => [key(paths.get(f.id)!), f]));
    const folders = new Map(files.filter((f) => f.kind === "folder").map((f) => [key(paths.get(f.id)!), f.id]));
    // The picture folder a file is in, made on disk or not, with any folders above it.
    const folderOf = async (path: string[]): Promise<number | null> => {
      let parentId: number | null = null;
      for (let depth = 1; depth < path.length; depth++) {
        const at = key(path.slice(0, depth));
        const known = folders.get(at);
        if (known !== undefined) parentId = known;
        else {
          if (pictures.has(at)) throw new Error("A picture has that folder's name.");
          parentId = (await addFolder(api, context.channel.id, parentId, path[depth - 1])).id;
          folders.set(at, parentId);
        }
      }
      return parentId;
    };
    const addPicture = async (name: string, parentId: number | null, hash: string, size: { width: number; height: number }) =>
      addProject(api, context.channel.id, { parentId, name, ...importedSize(size.width, size.height), background: "", hash: `mwc:${hash}`, ...creditValues([{ title: name }]) });

    for (const change of changes) {
      try {
        const file = change.path[change.path.length - 1];
        const mime = mimeOfName(file);
        if (!change.hash || !mime.startsWith("image/")) continue;
        const picture = pictures.get(key(change.kind === "moved" ? change.from! : change.path));
        if (picture && change.kind === "moved") {
          const parentId = await folderOf(change.path);
          if (parentId !== (picture.parent_id ?? null)) await moveFile(api, picture.id, parentId);
          if (nameOf(file) !== nameOf(change.from!.at(-1)!)) await renameFile(api, picture.id, nameOf(file));
          await context.adopt(change);
          continue;
        }
        const info = await context.imageInfo(change.hash, mime);
        if (!info.width || !info.height) throw new Error("Could not read the image dimensions.");
        const size = { width: info.width, height: info.height };
        if (!picture) {
          await addPicture(nameOf(file) || "Image", await folderOf(change.path), change.hash, size);
          await context.adopt(change);
          continue;
        }
        const strokes = context.rows("paint", tables.strokes).filter((s) => Number(s.file_id) === picture.id);
        const painting = strokes.some((s) => Date.now() - Date.parse(String(s.created_at)) < paintingMs);
        if (painting || (change.base && change.base !== outputHash(picture.image))) {
          // Painted in the app too: the version from disk becomes a picture of its own.
          const name = suffixedName(String(picture.name), "conflict");
          const { id } = await addPicture(name, (picture.parent_id ?? null) as number | null, change.hash, size);
          const folder = change.path.slice(0, -1);
          await context.adopt(change, [...folder, context.name(folder, `file:${id}`, withExtension(name, /\.[^.]+$/.exec(file)?.[0] ?? ".png"))]);
          continue;
        }
        await takePicture(api, context, toFile(picture as Row), `mwc:${change.hash}`, size);
        await context.adopt(change);
      } catch (e) {
        context.problem(change, (e as Error).message);
      }
    }
  },

  removal(changes, context) {
    const { files, paths } = layout(context);
    const byPath = new Map(files.filter((f) => f.kind !== "folder").map((f) => [key(paths.get(f.id)!), f]));
    const gone = changes.map((c) => byPath.get(key(c.path))).filter((f): f is JsonRow => !!f);
    if (!gone.length) return null;
    return {
      what: gone.length === 1 ? `The picture "${String(gone[0].name)}" was` : `${gone.length} pictures were`,
      remove: async () => {
        for (const f of gone) await removeFile(context.api("paint"), f.id);
      },
    };
  },
};
