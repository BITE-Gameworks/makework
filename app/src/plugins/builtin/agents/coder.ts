import { catchUp, coderStatus, heard, showTerminal } from "../../../agents/inbox";
import { serveConnector } from "../../../agents/connector";
import { agentLook, robotName } from "../bots/identity";
import type { BotType } from "../../types";
import { agent } from "./agent";

// A coding agent (Claude Code and others) run in the workspace's folder, through the workspace connector. It thinks
// with its own model, so this bot only lends it its skills and its name; its host's desktop app serves it.
export const coder: BotType = {
  look: { ...agentLook, presets: true },
  randomName: robotName,
  label: "Coding agent",
  description: "Lets a coding agent such as Claude Code, started in the workspace's console on the bot's host, work in the channels its permissions allow. Desktop app only.",
  permissions: [...(agent.permissions ?? []), "read:chat", "read:members", "run:code", "spawn"],
  settings: { categories: { label: "Limited to categories", type: "categories" } },
  commands: {
    status: { usage: "/status", help: "Says whether my agent is working, done or waiting for an answer.", run: (context) => coderStatus(context) },
    terminal: { usage: "/terminal", help: "Opens my terminal on the computer I work on, to continue the session there.", run: (context, { message }) => showTerminal(context, message.authorId) },
  },
  mention: heard,
  start: (context) => {
    void catchUp(context).catch((e) => console.warn("Messages to the Coder not read:", e));
    return serveConnector(context);
  },
};
