// Every built-in client plugin, in one list: the app registers them all at start. Each plugin in builtin/<name>/
// contributes its own channel types, views and data.
import { registerBuiltIn } from "../registry";
import { agentsPlugin } from "./agents";
import { botsPlugin } from "./bots";
import { browserPlugin } from "./browser";
import { codePlugin } from "./code";
import { chatPlugin } from "./chat";
import { designPlugin } from "./design";
import { diagramPlugin } from "./diagram";
import { docsPlugin } from "./docs";
import { filesPlugin } from "./files";
import { gitPlugin } from "./git";
import { paintPackage, paintPlugin } from "./paint";
import { tasksPlugin } from "./tasks";
import { sheetsPlugin } from "./sheets";
import { objectsPackage, objectsPlugin } from "./objects";
import { viewersPlugin } from "../../viewers";
import { voicePlugin } from "../../voice/plugin";

export function registerBuiltInPlugins(): void {
  // In the order the new channel form lists their channel types.
  registerBuiltIn(chatPlugin);
  registerBuiltIn(voicePlugin);
  registerBuiltIn(viewersPlugin);
  registerBuiltIn(gitPlugin);
  registerBuiltIn(filesPlugin);
  registerBuiltIn(tasksPlugin);
  registerBuiltIn(sheetsPlugin);
  registerBuiltIn(objectsPlugin, { workspacePackage: objectsPackage });
  registerBuiltIn(designPlugin);
  registerBuiltIn(diagramPlugin);
  registerBuiltIn(paintPlugin, { workspacePackage: paintPackage });
  registerBuiltIn(docsPlugin);
  registerBuiltIn(codePlugin);
  registerBuiltIn(browserPlugin);
  registerBuiltIn(botsPlugin);
  registerBuiltIn(agentsPlugin, { defaultOff: true });
}
