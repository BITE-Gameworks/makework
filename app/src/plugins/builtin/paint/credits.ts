// What pictures are made with: the credits their layers keep, and the files placed in them from other channels.
import { mergeCredits, type Credit } from "../../../core/credits";
import type { CreditSource } from "../../types";
import { listFiles, tables } from "./data";
import { toFile, toLayer, type Layer } from "./model";
import { parseObject } from "./objects";

// Also of a placed picture that was rasterized, which is still that picture.
export function layerCredits(layer: Pick<Layer, "credits" | "object">): Credit[] {
  const object = parseObject(layer.object);
  if (object?.type !== "picture") return layer.credits;
  if (object.link) return mergeCredits(layer.credits, [{ title: object.name, link: { channelId: object.link.channelId, itemId: object.link.itemId } }]);
  return layer.credits.length ? layer.credits : [{ title: object.name }];
}

export const creditsOf = (layers: Pick<Layer, "credits" | "object">[]) => mergeCredits(...layers.map(layerCredits));
export const creditValues = (credits: Credit[]) => (credits.length ? { credits: JSON.stringify(credits) } : {});

// A picture copied here comes back from the clipboard without what it was made with, so that is kept beside it.
let copied: { width: number; height: number; credits: Credit[] } | null = null;
type Size = { width: number; height: number };
export function rememberCopy({ width, height }: Size, credits: Credit[]) {
  copied = { width, height, credits };
}
export const pastedCredits = ({ width, height }: Size): Credit[] =>
  (copied?.width === width && copied.height === height ? copied.credits : [{ title: "Pasted picture" }]);

export const paintCredits: CreditSource = {
  async list({ api, channel }, { items }) {
    const [files, rows] = await Promise.all([listFiles(api, channel.id), api.read(tables.layers, { channel_id: channel.id })]);
    const names = new Map(files.map(toFile).filter((f) => f.kind === "file" && (!items || items.includes(f.id))).map((f) => [f.id, f.name]));
    return mergeCredits(rows.filter((r) => r.deleted !== true && names.has(Number(r.file_id))).map((r) => toLayer(r as Parameters<typeof toLayer>[0]))
      .flatMap((layer) => layerCredits(layer).map((c) => ({ title: names.get(layer.fileId), ...c }))));
  },
};
