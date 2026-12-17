import { solidView } from "../../solid";
import type { ClientPlugin } from "../../types";
import { browserSkills } from "./agentSkills";
import BrowserView from "./BrowserView";
import { browserOverview } from "./overview";
import { appVersion } from "../../../core/version";

export const browserPlugin: ClientPlugin = {
  manifest: {
    id: "makework.browser",
    icon: "channel-browser",
    name: "Browser",
    version: appVersion,
    description: "A web browser the channel's members use together: same page, clicks, typing, scrolling and videos. Desktop app only.",
    author: "MakeWork",
    contributes: {
      channelTypes: [
        { id: "browser", label: "Browser", description: "A web page everyone sees together", icon: "channel-browser", loader: "generic", keepAlive: 600, keepAliveAway: 60 },
      ],
    },
  },
  agentSkills: { browser: [...browserSkills] },
  channelViews: { browser: solidView(BrowserView) },
  overview: { browser: browserOverview },
};
