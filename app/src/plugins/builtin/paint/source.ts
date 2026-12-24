// An Image channel's pictures as files other channels can use: the flattened copy each keeps.
import type { FileSource } from "../../types";
import { filesContent } from "./content";
import { listFiles, setImage, tables } from "./data";
import { toFile } from "./model";
import { parseObject } from "./objects";
import { renderPicture } from "./raster";

export const paintSource: FileSource = {
  linkKind: "picture",
  async list({ api, channel }) {
    const [files, layers] = await Promise.all([listFiles(api, channel.id), api.read(tables.layers, { channel_id: channel.id })]);
    const uses = new Map<number, { channelId: number; itemId: number }[]>();
    for (const layer of layers) {
      const object = layer.deleted === true ? null : parseObject(String(layer.object ?? ""));
      if (object?.type !== "picture" || !object.link) continue;
      const list = uses.get(Number(layer.file_id)) ?? [];
      uses.set(Number(layer.file_id), [...list, object.link]);
    }
    return files.map(toFile).map((f) => ({
      id: f.id, parentId: f.parentId, kind: f.kind, name: f.kind === "folder" ? f.name : `${f.name}.png`, mime: "image/png", size: 0, url: f.image, uses: uses.get(f.id),
    }));
  },
  async make({ api, channel, files }, itemId) {
    const file = (await listFiles(api, channel.id)).map(toFile).find((f) => f.id === itemId);
    if (!file) throw new Error("That picture is no longer in its channel.");
    const content = filesContent(files);
    const image = await content.store(await renderPicture(api, content, file), `${file.name}.png`);
    await setImage(api, file.id, image);
    return image;
  },
};
