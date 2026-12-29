// A Design channel's frames as pictures other channels can use, kept as files (media/renders).
import type { PluginClient } from "../../../api/client";
import type { ChannelFiles, FileSource } from "../../types";
import { svgFile } from "../canvas/export";
import { keepRender, rendersIn, type Work } from "../media/renders";
import { listNodes, tables } from "./data";
import { exportSvg, pictureFile } from "./export";
import { imageOf, snapshotOf } from "./exportProvider";
import type { DesignNode } from "./model";

const usable = (n: DesignNode) => (n.kind === "frame" && n.parentId === null) || n.props.exports.length > 0;

export async function frameWork(api: PluginClient, files: ChannelFiles, channelId: number, id: number): Promise<Work | null> {
  const { source } = await snapshotOf(api, channelId, imageOf(files));
  const node = source.node(id);
  if (!node) return null;
  const { svg, width, height } = await exportSvg(source, id);
  return {
    madeFrom: svg,
    async render() {
      const { name, blob } = await svgFile(svg, width, height, node.name || "Frame", { scale: 1, format: "png", suffix: "" });
      return new File([blob], name, { type: "image/png" });
    },
  };
}

export const designSource: FileSource = {
  linkKind: "node",
  async list({ api, channel }) {
    const [nodes, renders] = await Promise.all([listNodes(api, channel.id), rendersIn({ api, channelId: channel.id, table: tables.renders })]);
    return nodes.filter(usable).map((n) => ({
      id: n.id, parentId: null, kind: "file", name: `${n.name.trim() || "Frame"}.png`, mime: "image/png", size: 0, url: renders.get(n.id)?.url ?? "",
    }));
  },
  async remake({ api, channel, files }, itemId, how) {
    const { source } = await snapshotOf(api, channel.id, imageOf(files!));
    if (!source.node(itemId)) throw new Error("That layer is no longer in its channel.");
    return pictureFile(source, itemId, how);
  },
  async make({ api, channel, files }, itemId) {
    const work = await frameWork(api, files!, channel.id, itemId);
    if (!work) throw new Error("That frame is no longer in its channel.");
    return keepRender({ api, files: files!, channelId: channel.id, table: tables.renders }, itemId, work);
  },
};
