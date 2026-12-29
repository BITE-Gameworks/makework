// The entry of the plugin's .mwp (vite.packages.ts), for apps without it built in (packageKit.ts).
import { addStyle, followedHistory } from "../../packageKit";
import { solidView } from "../../solid";
import type { ChannelContext, ClientPlugin } from "../../types";
import { socialsCore } from "./plugin";
import css from "./socials.css?inline";
import SocialsView from "./SocialsView";

const view = solidView(SocialsView);

const socialsPackagePlugin: ClientPlugin = {
  ...socialsCore,
  channelViews: {
    socials(element, context: ChannelContext) {
      addStyle("makework-socials-style", css);
      const followed = followedHistory(context.history, element);
      const stop = view(element, { ...context, history: followed.history });
      return () => {
        stop?.();
        followed.dispose();
      };
    },
  },
};

export default socialsPackagePlugin;
