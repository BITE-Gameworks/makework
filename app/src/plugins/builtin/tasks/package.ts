// The entry of the plugin's .mwp (vite.packages.ts), for apps whose built-in tasks is older (packageKit.ts).
import { addStyle as addStyleOnce, followedHistory } from "../../packageKit";
import type { ChannelContext, ClientPlugin } from "../../types";
import viewsCss from "../views.css?inline";
import tagChipCss from "../../../ui/TagChip.css?inline";
import tasksCss from "./tasks.css?inline";
import { tasksCore } from "./plugin";

const addStyle = () => addStyleOnce("makework-tasks-style", [viewsCss, tagChipCss, tasksCss].join("\n"));

const tasksPackagePlugin: ClientPlugin = {
  ...tasksCore,
  channelViews: {
    tasks(element, context: ChannelContext) {
      addStyle();
      const followed = followedHistory(context.history, element);
      const stop = tasksCore.channelViews!.tasks(element, { ...context, history: followed.history });
      return () => {
        stop?.();
        followed.dispose();
      };
    },
  },
};

export default tasksPackagePlugin;
