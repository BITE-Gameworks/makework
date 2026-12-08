// The entry of the plugin's .mwp (vite.packages.ts), for apps without it built in (packageKit.ts).
import { addStyle as addStyleOnce, followedHistory } from "../../packageKit";
import type { ChannelContext, ClientPlugin } from "../../types";
import css from "./objects.css?inline";
import { objectsCore } from "./plugin";

const styleId = "makework-objects-style";
const addStyle = () => addStyleOnce(styleId, css);

const objectsPackagePlugin: ClientPlugin = {
  ...objectsCore,
  channelViews: {
    objects(element, context: ChannelContext) {
      addStyle();
      const followed = followedHistory(context.history, element);
      const stop = objectsCore.channelViews!.objects(element, { ...context, history: followed.history });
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
