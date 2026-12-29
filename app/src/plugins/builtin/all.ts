// Every built-in client plugin, in one list. Each plugin in builtin/<name>/ contributes its own channel types, views and
// data. Lightweight mode takes light.ts instead (index.ts).
import { isBuiltInRegistered, registerBuiltIn } from "../registry";
import { agentsPlugin } from "./agents";
import { bookmarksPackage, bookmarksPlugin } from "./bookmarks";
import { botsPlugin } from "./bots";
import { browserPlugin } from "./browser";
import { codePlugin } from "./code";
import { chatPlugin } from "./chat";
import { designPackage, designPlugin } from "./design";
import { diagramPackage, diagramPlugin } from "./diagram";
import { docsPackage, docsPlugin } from "./docs";
import { filesPlugin } from "./files";
import { gitPlugin } from "./git";
import { paintPackage, paintPlugin } from "./paint";
import { tasksPackage, tasksPlugin } from "./tasks";
import { sheetsPackage, sheetsPlugin } from "./sheets";
import { objectsPackage, objectsPlugin } from "./objects";
import { socialsPackage, socialsPlugin } from "./socials";
import { searPlugin } from "./sear";
import { dashboardPackage, dashboardPlugin } from "./dashboard";
import { soundPackage, soundPlugin } from "./sound";
import { videoPackage, videoPlugin } from "./video";
import { viewersPlugin } from "../../viewers";
import { voicePlugin } from "../../voice/plugin";

// Lightweight mode may have registered some already, and a newer signed copy may have taken the place of one since.
const register: typeof registerBuiltIn = (plugin, options) => {
  if (!isBuiltInRegistered(plugin.manifest.id)) registerBuiltIn(plugin, options);
};

export function registerAll(): void {
  // In the order the new channel form lists their channel types.
  register(chatPlugin);
  register(voicePlugin);
  register(viewersPlugin);
  register(gitPlugin);
  register(filesPlugin);
  register(tasksPlugin, { workspacePackage: tasksPackage });
  register(sheetsPlugin, { workspacePackage: sheetsPackage });
  register(objectsPlugin, { workspacePackage: objectsPackage });
  register(socialsPlugin, { workspacePackage: socialsPackage });
  register(dashboardPlugin, { workspacePackage: dashboardPackage });
  register(soundPlugin, { workspacePackage: soundPackage });
  register(videoPlugin, { workspacePackage: videoPackage });
  register(designPlugin, { workspacePackage: designPackage });
  register(diagramPlugin, { workspacePackage: diagramPackage });
  register(paintPlugin, { workspacePackage: paintPackage });
  register(docsPlugin, { workspacePackage: docsPackage });
  register(bookmarksPlugin, { workspacePackage: bookmarksPackage });
  register(codePlugin);
  register(browserPlugin);
  register(searPlugin);
  register(botsPlugin);
  register(agentsPlugin, { defaultOff: true });
}
