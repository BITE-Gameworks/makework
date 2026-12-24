import { solidView } from "../../solid";
import type { ClientPlugin } from "../../types";
import { searIcon } from "./icon";
import manifest from "./manifest.json";
import { addressSetting, searProvider } from "./provider";
import SearchView from "./SearchView";
import { serverSetting } from "./server";

export const searPlugin: ClientPlugin = {
  manifest: {
    ...manifest,
    icon: searIcon,
    contributes: {
      channelTypes: [{ id: "websearch", label: "Search", description: "Private web search; nothing searched for is kept in the workspace", icon: "search", loader: "list" }],
    },
  },
  channelViews: { websearch: solidView(SearchView) },
  search: searProvider,
  settings: [serverSetting, addressSetting],
};
