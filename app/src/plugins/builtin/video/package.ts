// The entry of the plugin's .mwp (vite.packages.ts), for apps without it built in (packageKit.ts).
import { addStyle } from "../../packageKit";
import { solidView } from "../../solid";
import type { ClientPlugin } from "../../types";
import codeCss from "../code/code.css?inline";
import designCss from "../design/design.css?inline";
import generateCss from "../generate/generate.css?inline";
import effectsCss from "../media/effects.css?inline";
import keysCss from "../media/keys.css?inline";
import mediaCss from "../media/media.css?inline";
import sourcesCss from "../media/sources.css?inline";
import viewsCss from "../views.css?inline";
import videoCss from "./video.css?inline";
import { videoCore } from "./plugin";
import VideoView from "./VideoView";

const style = [viewsCss, codeCss, designCss, effectsCss, keysCss, sourcesCss, generateCss, mediaCss, videoCss].join("\n");

// The view with its styles, for the built-in plugin too.
export function StyledVideoView(props: Parameters<typeof VideoView>[0]) {
  addStyle("makework-video-style", style);
  return VideoView(props);
}

const plugin: ClientPlugin = {
  ...videoCore,
  channelViews: { video: solidView(StyledVideoView) },
};

export default plugin;
