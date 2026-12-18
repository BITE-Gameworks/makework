import { solidView } from "../../solid";
import type { ClientPlugin } from "../../types";
import { chatSkills, chatIndex } from "./agentSkills";
import ChatView from "./ChatView";
import { quoteEmbed } from "./Quote";
import { getMessage, listMessages, postMessage, snippet } from "./data";
import "./scheduled";
import { chatPreview } from "./Preview";
import { chatOverview } from "./overview";
import { appVersion } from "../../../core/version";

export const chatPlugin: ClientPlugin = {
  manifest: {
    id: "makework.chat",
    icon: "channel-chat",
    name: "Chat",
    version: appVersion,
    description: "Text channels with markdown, code, threads, reactions, polls and attachments.",
    author: "MakeWork",
    contributes: {
      channelTypes: [
        { id: "chat", label: "Text chat", description: "Messages, threads, polls and pins", icon: "channel-chat", loader: "messages" },
      ],
    },
  },
  agentSkills: { chat: [...chatSkills] },
  agentIndex: { chat: chatIndex },
  channelViews: { chat: solidView(ChatView) },
  conversation: { type: "chat", view: solidView(ChatView) },
  preview: { chat: chatPreview },
  // Sent here as a message: forwarded messages, links and text.
  share: {
    chat: {
      accepts: ["text", "link"],
      label: "Send as a message",
      async receive(item, ctx) {
        const text = item.kind === "link" ? (item.title ? `[${item.title}](${item.url})` : item.url) : item.kind === "text" ? item.text : "";
        await postMessage(ctx.api, ctx.channel.id, null, text, []);
        return `Sent to #${ctx.channel.name}.`;
      },
    },
  },
  overview: { chat: chatOverview },
  links: {
    chat: {
      async resolve(target, ctx) {
        if (target.kind !== "message") return null;
        const m = await getMessage(ctx.api, Number(target.id));
        if (m.deleted) return null;
        const body = m.body.replace(/<@(\d+)>/g, (_, id: string) => `@${ctx.users.get(Number(id)).displayName}`);
        return { title: `${ctx.users.get(m.authorId).displayName}: ${snippet(body, 40)}`, icon: m.kind === "poll" ? "poll" : "comment" };
      },
      embed: quoteEmbed,
      async search(query, ctx) {
        const messages = await listMessages(ctx.api, ctx.channel.id);
        return messages.filter((m) => m.body.toLowerCase().includes(query)).slice(-5).reverse().map((m) => ({
          kind: "message", id: m.id, icon: m.kind === "poll" ? "poll" : "comment",
          title: snippet(m.body, 50), detail: ctx.users.get(m.authorId).displayName,
        }));
      },
    },
  },
};
