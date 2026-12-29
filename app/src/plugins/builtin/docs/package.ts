// The entry of the plugin's .mwp (vite.packages.ts), for apps whose built-in docs is older (packageKit.ts).
import { addStyle as addStyleOnce, followedHistory } from "../../packageKit";
import { solidView } from "../../solid";
import type { ChannelContext, ClientPlugin } from "../../types";
import confirmCss from "../../../ui/ConfirmPrompt.css?inline";
import pageBarCss from "../../../ui/PageBar.css?inline";
import popoverCss from "../../../ui/Popover.css?inline";
import viewsCss from "../views.css?inline";
import docsCss from "./docs.css?inline";
import sitesCss from "./sites.css?inline";
import { docsCore } from "./plugin";
import DocsView from "./DocsView";

const view = solidView(DocsView);

const addStyle = () => addStyleOnce("makework-docs-style", [popoverCss, confirmCss, pageBarCss, viewsCss, docsCss, sitesCss].join("\n"));

const docsPackagePlugin: ClientPlugin = {
  ...docsCore,
  channelViews: {
    docs(element, context: ChannelContext) {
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

export default docsPackagePlugin;
