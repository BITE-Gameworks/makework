// The entry of the plugin's .mwp (vite.packages.ts), for apps without it built in (packageKit.ts).
import { addStyle } from "../../packageKit";
import { solidView } from "../../solid";
import type { ClientPlugin, PluginManifest } from "../../types";
import codeCss from "../code/code.css?inline";
import designCss from "../design/design.css?inline";
import generateCss from "../generate/generate.css?inline";
import effectsCss from "../media/effects.css?inline";
import mediaCss from "../media/media.css?inline";
import sourcesCss from "../media/sources.css?inline";
import viewsCss from "../views.css?inline";
import manifest from "./manifest.json";
import { timelineLinks } from "../media/timelineLinks";
import { tables } from "./model";
import { soundCredits, soundSource } from "./source";
import soundCss from "./sound.css?inline";
import SoundView from "./SoundView";

export const soundStyle = [viewsCss, codeCss, designCss, effectsCss, sourcesCss, generateCss, mediaCss, soundCss].join("\n");

const plugin: ClientPlugin = {
  manifest: {
    ...(manifest as PluginManifest),
    icon: "channel-sound",
    contributes: { channelTypes: [
      { id: "sound", label: "Audio", icon: "channel-sound", description: manifest.description, loader: "list" },
    ] },
  },
  sources: { sound: soundSource },
  credits: { sound: soundCredits },
  links: { sound: timelineLinks(tables.timelines) },
  channelViews: { sound: solidView((p) => { addStyle("makework-sound-style", soundStyle); return SoundView(p); }) },
};

export default plugin;
