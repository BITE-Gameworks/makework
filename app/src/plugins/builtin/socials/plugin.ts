// What the built-in plugin and its workspace package (package.ts) share.
import type { ClientPlugin, PluginManifest } from "../../types";
import { socialsBot } from "./bot";
import { emptyDraft, savePost } from "./data";
import { socialsDatasets } from "./datasets";
import packageManifest from "./manifest.json";
import { loadSocials, readWith } from "./model";
import { socialsOverview } from "./overview";

const nobody = () => false;

export const socialsCore: ClientPlugin = {
  manifest: {
    ...(packageManifest as Pick<PluginManifest, "id" | "name" | "version" | "description" | "author" | "data">),
    icon: "channel-socials",
    contributes: {
      channelTypes: [{
        id: "socials", label: "Socials", description: "Post to several social media accounts, answer from one inbox, see how posts do",
        icon: "channel-socials", loader: "list",
      }],
    },
  },
  bots: { socials: socialsBot },
  overview: { socials: socialsOverview },
  datasets: { socials: socialsDatasets },
  // Text from elsewhere (release notes, a page) starts a draft.
  share: {
    socials: {
      accepts: ["text", "link"],
      label: "Write a post from it",
      async receive(item, { api, channel, users }) {
        const me = users.me();
        if (me === null) throw new Error("Sign in first.");
        const text = item.kind === "text" ? item.text : [item.title, item.url].filter(Boolean).join("\n");
        await savePost(api, channel.id, me, { ...emptyDraft(), text, title: item.kind === "text" ? item.title ?? "" : "" });
        return `Saved a draft in #${channel.name}. Choose its accounts there.`;
      },
    },
  },
  links: {
    socials: {
      async resolve(target, { api, channel }) {
        if (target.kind === "message") {
          const message = (await loadSocials(readWith(api), channel.id, nobody)).messages.find((m) => m.id === Number(target.id));
          return message ? { title: `${message.fromName}: ${message.text.slice(0, 60)}`, detail: "Message", icon: "messages" } : null;
        }
        if (target.kind !== "post") return null;
        const post = (await loadSocials(readWith(api), channel.id, nobody)).posts.find((p) => p.id === Number(target.id));
        return post ? { title: (post.title || post.text).slice(0, 80) || "Post", detail: "Post", icon: "channel-socials" } : null;
      },
      async search(query, { api, channel }) {
        const wanted = query.toLowerCase();
        return (await loadSocials(readWith(api), channel.id, nobody)).posts.filter((p) => `${p.title} ${p.text}`.toLowerCase().includes(wanted)).slice(0, 5)
          .map((p) => ({ kind: "post", id: p.id, title: (p.title || p.text).slice(0, 80), detail: "Post", icon: "channel-socials" }));
      },
    },
  },
};
