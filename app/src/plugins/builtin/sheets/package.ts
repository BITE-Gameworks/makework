// The entry of the plugin's .mwp (vite.packages.ts), for apps whose built-in sheets is older (packageKit.ts).
import { addStyle as addStyleOnce, followedHistory } from "../../packageKit";
import type { ChannelContext, ClientPlugin } from "../../types";
import viewsCss from "../views.css?inline";
import sheetsCss from "./sheets.css?inline";
import { sheetsCore } from "./plugin";

const addStyle = () => addStyleOnce("makework-sheets-style", [viewsCss, sheetsCss].join("\n"));

const sheetsPackagePlugin: ClientPlugin = {
  ...sheetsCore,
  channelViews: {
    sheets(element, context: ChannelContext) {
      addStyle();
      const followed = followedHistory(context.history, element);
      const stop = sheetsCore.channelViews!.sheets(element, { ...context, history: followed.history });
      return () => {
        stop?.();
        followed.dispose();
      };
    },
  },
};

export default sheetsPackagePlugin;
