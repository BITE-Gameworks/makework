// The entry of the plugin's .mwp (vite.packages.ts), for apps whose built-in design is older (packageKit.ts).
import { addStyle as addStyleOnce, followedHistory } from "../../packageKit";
import { solidView } from "../../solid";
import type { ChannelContext, ClientPlugin } from "../../types";
import canvasCss from "../canvas/canvas.css?inline";
import keysCss from "../media/keys.css?inline";
import viewsCss from "../views.css?inline";
import designCss from "./design.css?inline";
import { designCore } from "./plugin";
import DesignView from "./DesignView";

const view = solidView(DesignView);

const addStyle = () => addStyleOnce("makework-design-style", [viewsCss, canvasCss, designCss, keysCss].join("\n"));

const designPackagePlugin: ClientPlugin = {
  ...designCore,
  channelViews: {
    design(element, context: ChannelContext) {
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

export default designPackagePlugin;
