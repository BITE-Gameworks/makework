import { serveConnector } from "../../../agents/connector";
import { agentLook, robotName } from "../bots/identity";
import type { BotType } from "../../types";
import { agent } from "./agent";

// A coding agent (Claude Code and others) run in the workspace's folder, through the workspace connector. It thinks
// with its own model, so this bot only lends it its skills and its name; its host's desktop app serves it.
export const coder: BotType = {
  look: agentLook,
  randomName: robotName,
  label: "Coding agent",
  description: "Lets a coding agent such as Claude Code, started in the workspace's console on the bot's host, work in the channels its permissions allow. Desktop app only.",
  permissions: [...(agent.permissions ?? []), "read:chat", "read:members", "run:code", "spawn"],
  start: (context) => serveConnector(context),
};
