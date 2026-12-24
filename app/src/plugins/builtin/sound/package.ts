// The entry of the plugin's .mwp (vite.packages.ts), for apps without it built in (packageKit.ts).
import { addStyle } from "../../packageKit";
import { solidView } from "../../solid";
import type { ClientPlugin } from "../../types";
import codeCss from "../code/code.css?inline";
import designCss from "../design/design.css?inline";
import generateCss from "../generate/generate.css?inline";
import effectsCss from "../media/effects.css?inline";
import mediaCss from "../media/media.css?inline";
import sourcesCss from "../media/sources.css?inline";
import viewsCss from "../views.css?inline";
import soundCss from "./sound.css?inline";
import { soundCore } from "./plugin";
import SoundView from "./SoundView";

const style = [viewsCss, codeCss, designCss, effectsCss, sourcesCss, generateCss, mediaCss, soundCss].join("\n");

// The view with its styles, for the built-in plugin too.
export function StyledSoundView(props: Parameters<typeof SoundView>[0]) {
  addStyle("makework-sound-style", style);
  return SoundView(props);
}

const plugin: ClientPlugin = {
  ...soundCore,
  channelViews: { sound: solidView(StyledSoundView) },
};

export default plugin;
