// The entry of the plugin's .mwp (vite.packages.ts), for apps without it built in (packageKit.ts).
import { addStyle as addStyleOnce, followedHistory } from "../../packageKit";
import { solidView } from "../../solid";
import type { ChannelContext, ClientPlugin } from "../../types";
import css from "./objects.css?inline";
import { objectsCore } from "./plugin";
import ObjectsView from "./ObjectsView";

const view = solidView(ObjectsView);

const styleId = "makework-objects-style";
const addStyle = () => addStyleOnce(styleId, css);

const objectsPackagePlugin: ClientPlugin = {
  ...objectsCore,
  channelViews: {
    objects(element, context: ChannelContext) {
      addStyle();
      const followed = followedHistory(context.history, element);
      const stop = view(element, { ...context, history: followed.history });
      return () => {
        stop?.();
        followed.dispose();
      };
    },
  },
  exports: {
    objects: {
      ...objectsCore.exports!.objects,
      render(id, kind, context, element) {
        addStyle();
        return objectsCore.exports!.objects.render(id, kind, context, element);
      },
    },
  },
};

export default objectsPackagePlugin;
