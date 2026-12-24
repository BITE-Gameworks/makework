// The entry of the plugin's .mwp (vite.packages.ts), for apps without it built in (packageKit.ts).
import { addStyle as addStyleOnce, followedHistory } from "../../packageKit";
import { solidView } from "../../solid";
import type { ChannelContext, ClientPlugin } from "../../types";
import colorPickerCss from "../../../ui/ColorPicker.css?inline";
import colorSwatchesCss from "../../../ui/ColorSwatches.css?inline";
import tagChipCss from "../../../ui/TagChip.css?inline";
import viewsCss from "../views.css?inline";
import bookmarksCss from "./bookmarks.css?inline";
import { bookmarksCore } from "./plugin";
import BookmarksView from "./BookmarksView";

const view = solidView(BookmarksView);

const addStyle = () => addStyleOnce("makework-bookmarks-style", [viewsCss, tagChipCss, colorSwatchesCss, colorPickerCss, bookmarksCss].join("\n"));

const bookmarksPackagePlugin: ClientPlugin = {
  ...bookmarksCore,
  channelViews: {
    bookmarks(element, context: ChannelContext) {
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

export default bookmarksPackagePlugin;
