// The entry of the plugin's .mwp (vite.packages.ts), for apps whose built-in diagram is older (packageKit.ts).
import { addStyle as addStyleOnce, followedHistory } from "../../packageKit";
import { solidView } from "../../solid";
import type { ChannelContext, ClientPlugin } from "../../types";
import canvasCss from "../canvas/canvas.css?inline";
import viewsCss from "../views.css?inline";
import diagramCss from "./diagram.css?inline";
import { diagramCore } from "./plugin";
import DiagramView from "./DiagramView";

const view = solidView(DiagramView);

const addStyle = () => addStyleOnce("makework-diagram-style", [viewsCss, canvasCss, diagramCss].join("\n"));

const diagramPackagePlugin: ClientPlugin = {
  ...diagramCore,
  channelViews: {
    diagram(element, context: ChannelContext) {
      addStyle();
      const followed = followedHistory(context.history, element);
      const stop = view(element, { ...context, history: followed.history });
      return () => {
        stop?.();
        followed.dispose();
      };
    },
  },
};

export default diagramPackagePlugin;
