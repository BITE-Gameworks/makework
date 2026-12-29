// Every built-in client plugin, in one list: the app registers them all at start. Each plugin in builtin/<name>/
// contributes its own channel types, views and data.
import { registerBuiltIn } from "../registry";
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

export function registerBuiltInPlugins(): void {
  // In the order the new channel form lists their channel types.
  registerBuiltIn(chatPlugin);
  registerBuiltIn(voicePlugin);
  registerBuiltIn(viewersPlugin);
  registerBuiltIn(gitPlugin);
  registerBuiltIn(filesPlugin);
  registerBuiltIn(tasksPlugin, { workspacePackage: tasksPackage });
  registerBuiltIn(sheetsPlugin, { workspacePackage: sheetsPackage });
  registerBuiltIn(objectsPlugin, { workspacePackage: objectsPackage });
  registerBuiltIn(socialsPlugin, { workspacePackage: socialsPackage });
  registerBuiltIn(dashboardPlugin, { workspacePackage: dashboardPackage });
  registerBuiltIn(soundPlugin, { workspacePackage: soundPackage });
  registerBuiltIn(videoPlugin, { workspacePackage: videoPackage });
  registerBuiltIn(designPlugin, { workspacePackage: designPackage });
  registerBuiltIn(diagramPlugin, { workspacePackage: diagramPackage });
  registerBuiltIn(paintPlugin, { workspacePackage: paintPackage });
  registerBuiltIn(docsPlugin, { workspacePackage: docsPackage });
  registerBuiltIn(bookmarksPlugin, { workspacePackage: bookmarksPackage });
  registerBuiltIn(codePlugin);
  registerBuiltIn(browserPlugin);
  registerBuiltIn(searPlugin);
  registerBuiltIn(botsPlugin);
  registerBuiltIn(agentsPlugin, { defaultOff: true });
}
