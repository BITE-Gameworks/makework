// A whole design channel as a PNG data URL, for agents to look at.
import { svgForModel } from "../../../agents/images";
import type { DesignNode } from "./model";
import { designSvg } from "./quickSvg";

export async function designPng(nodes: DesignNode[]): Promise<string> {
  const { svg, width, height } = designSvg(nodes);
  return svgForModel(svg, width, height);
}
