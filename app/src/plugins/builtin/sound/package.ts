// The entry of the plugin's .mwp (vite.packages.ts), for apps without it built in (packageKit.ts).
import { addStyle } from "../../packageKit";
import { solidView } from "../../solid";
import type { ClientPlugin, PluginManifest } from "../../types";
import codeCss from "../code/code.css?inline";
import designCss from "../design/design.css?inline";
import effectsCss from "../media/effects.css?inline";
import mediaCss from "../media/media.css?inline";
import sourcesCss from "../media/sources.css?inline";
import viewsCss from "../views.css?inline";
import manifest from "./manifest.json";
import { isDeleted, tables, toTimeline } from "./model";
import { soundSource } from "./source";
import soundCss from "./sound.css?inline";
import SoundView from "./SoundView";

export const soundStyle = [viewsCss, codeCss, designCss, effectsCss, sourcesCss, mediaCss, soundCss].join("\n");

const plugin: ClientPlugin = {
  manifest: {
    ...(manifest as PluginManifest),
    icon: "channel-sound",
    contributes: { channelTypes: [
      { id: "sound", label: "Audio", icon: "channel-sound", description: manifest.description, loader: "list" },
    ] },
  },
  sources: { sound: soundSource },
  links: { sound: {
    async resolve(target, { api }) {
      if (target.kind !== "timeline") return null;
      const [row] = await api.read(tables.timelines, { id: Number(target.id) });
      return row && !isDeleted(row) ? { title: toTimeline(row).name, icon: "columns" } : null;
    },
    async search(query, { api, channel }) {
      return (await api.read(tables.timelines, { channel_id: channel.id })).filter((r) => !isDeleted(r)).map(toTimeline)
        .filter((t) => t.name.toLowerCase().includes(query.toLowerCase())).slice(0, 5)
        .map((t) => ({ kind: "timeline", id: t.id, title: t.name, icon: "columns" }));
    },
  } },
  channelViews: { sound: solidView((p) => { addStyle("makework-sound-style", soundStyle); return SoundView(p); }) },
};

export default plugin;
