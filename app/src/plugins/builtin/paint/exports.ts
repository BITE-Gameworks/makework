// Pictures as exports, for `$` embeds and saved files: drawn from their layers as they are now, and again as they change.
import { listFiles } from "./data";
import type { PluginClient } from "../../../api/client";
import type { ExportProvider } from "../../types";
import { toFile, type PaintFile } from "./model";
import { filesContent } from "./content";
import { renderPicture } from "./raster";

const redrawDelay = 500;

async function pictures(api: PluginClient, channelId: number): Promise<PaintFile[]> {
  return (await listFiles(api, channelId)).map(toFile).filter((f) => f.kind === "file");
}

async function picture(api: PluginClient, channelId: number, id: number | string): Promise<PaintFile> {
  const found = (await pictures(api, channelId)).find((f) => f.id === Number(id));
  if (!found) throw new Error("That picture is no longer in this channel.");
  return found;
}

const safeName = (name: string) => name.replace(/[/\\:*?"<>|\u0000-\u001f]/g, "_").trim() || "Picture";

export const paintExports: ExportProvider = {
  link: (id) => ({ kind: "picture", id }),

  async list(context) {
    return (await pictures(context.api, context.channel.id)).map((f) => ({ id: f.id, name: f.name, kinds: ["image"] }));
  },

  async render(id, kind, context, element) {
    if (kind !== "image") throw new Error(`Pictures don't export as '${kind}'.`);
    let current = true;
    let objectUrl: string | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const draw = async () => {
      try {
        const file = await picture(context.api, context.channel.id, id);
        const blob = await renderPicture(context.api, filesContent(context.files), file);
        if (!current) return;
        if (objectUrl) URL.revokeObjectURL(objectUrl);
        objectUrl = URL.createObjectURL(blob);
        const image = document.createElement("img");
        image.alt = file.name;
        image.src = objectUrl;
        if (file.pixelArt) image.style.imageRendering = "pixelated";
        element.replaceChildren(image);
      } catch {
        if (current) element.textContent = "This picture is deleted or unavailable.";
      }
    };
    const unsubscribe = context.api.onEvent(() => {
      clearTimeout(timer);
      timer = setTimeout(() => void draw(), redrawDelay);
    });
    await draw();
    return () => {
      current = false;
      clearTimeout(timer);
      unsubscribe();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      element.replaceChildren();
    };
  },

  async file(id, format, context) {
    if (format !== "png") throw new Error(`Pictures export as PNG, not '${format}'.`);
    const file = await picture(context.api, context.channel.id, id);
    return { name: `${safeName(file.name)}.png`, blob: await renderPicture(context.api, filesContent(context.files), file) };
  },
};
