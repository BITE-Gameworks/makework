// The entry of the plugin's .mwp (vite.packages.ts), for apps without it built in (packageKit.ts).
import { addStyle, followedHistory } from "../../packageKit";
import { solidView } from "../../solid";
import type { ChannelContext, ClientPlugin } from "../../types";
import keymapCss from "../../../ui/KeymapPanel.css?inline";
import canvasCss from "../canvas/canvas.css?inline";
import codeCss from "../code/code.css?inline";
import designCss from "../design/design.css?inline";
import effectsCss from "../media/effects.css?inline";
import sourcesCss from "../media/sources.css?inline";
import viewsCss from "../views.css?inline";
import generateCss from "../generate/generate.css?inline";
import paintCss from "./paint.css?inline";
import { paintCore } from "./plugin";
import PaintView from "./PaintView";

const view = solidView(PaintView);

const css = [viewsCss, canvasCss, codeCss, designCss, keymapCss, effectsCss, sourcesCss, generateCss, paintCss].join("\n");

const paintPackagePlugin: ClientPlugin = {
  ...paintCore,
  channelViews: {
    paint(element, context: ChannelContext) {
      addStyle("makework-paint-style", css);
      const followed = followedHistory(context.history, element);
      const stop = view(element, { ...context, history: followed.history });
      return () => {
        stop?.();
        followed.dispose();
      };
    },
  },
};

export default paintPackagePlugin;
