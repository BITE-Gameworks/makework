// The entry of the plugin's .mwp (vite.packages.ts), for apps without it built in (packageKit.ts).
import { addStyle } from "../../packageKit";
import { solidView } from "../../solid";
import type { ClientPlugin, PluginManifest } from "../../types";
import codeCss from "../code/code.css?inline";
import designCss from "../design/design.css?inline";
import generateCss from "../generate/generate.css?inline";
import effectsCss from "../media/effects.css?inline";
import keysCss from "../media/keys.css?inline";
import mediaCss from "../media/media.css?inline";
import sourcesCss from "../media/sources.css?inline";
import { timelineLinks } from "../media/timelineLinks";
import viewsCss from "../views.css?inline";
import manifest from "./manifest.json";
import { tables } from "./model";
import { videoCredits, videoSource } from "./source";
import videoCss from "./video.css?inline";
import VideoView from "./VideoView";

const style = [viewsCss, codeCss, designCss, effectsCss, keysCss, sourcesCss, generateCss, mediaCss, videoCss].join("\n");

const plugin: ClientPlugin = {
  manifest: {
    ...(manifest as PluginManifest),
    icon: "channel-video",
    contributes: { channelTypes: [
      { id: "video", label: "Video", icon: "channel-video", description: manifest.description, loader: "list" },
    ] },
  },
  sources: { video: videoSource },
  credits: { video: videoCredits },
  links: { video: timelineLinks(tables.timelines) },
  channelViews: { video: solidView((p) => { addStyle("makework-video-style", style); return VideoView(p); }) },
};

export default plugin;
