// The built-in plugins of lightweight mode (core/lightMode.ts), in the order of all.ts. Bots stay: chat shows their looks
// and suggests their commands.
import { registerBuiltIn } from "../registry";
import { botsPlugin } from "./bots";
import { chatPlugin } from "./chat";
import { tasksPackage, tasksPlugin } from "./tasks";
import { viewersPlugin } from "../../viewers";
import { voicePlugin } from "../../voice/plugin";
import { registerLightExports } from "./lightExports";

export function registerLight(): void {
  registerBuiltIn(chatPlugin);
  registerBuiltIn(voicePlugin);
  registerBuiltIn(viewersPlugin);
  registerBuiltIn(tasksPlugin, { workspacePackage: tasksPackage });
  registerBuiltIn(botsPlugin);
  registerLightExports();
}
