import { Match, Switch } from "solid-js";
import PluginSettings from "../plugins/PluginSettings";
import ThemeSettings from "../theme/ThemeSettings";
import AudioSettings from "../voice/AudioSettings";
import AccountSettings from "./AccountSettings";
import AboutSettings from "./AboutSettings";
import AiSettings from "./AiSettings";
import ApplicationSettings from "./ApplicationSettings";
import { aiEnabled } from "../core/ai";
import ProfileSettings from "./ProfileSettings";
import ServicesSettings from "./ServicesSettings";

// The app's settings sections, shown in the overlay page (shell/Overlays.tsx).
export default function SettingsContent(props: { section: string }) {
  const section = () => props.section;
  return (
    <Switch>
      <Match when={section() === "account"}>
        <div class="mw-fade-in"><AccountSettings /></div>
      </Match>
      <Match when={section() === "profile"}>
        <div class="mw-fade-in"><ProfileSettings /></div>
      </Match>
      <Match when={section() === "appearance"}>
        <div class="mw-fade-in"><ThemeSettings /></div>
      </Match>
      <Match when={section() === "audio"}>
        <div class="mw-fade-in"><AudioSettings /></div>
      </Match>
      <Match when={section() === "ai" && aiEnabled()}>
        <div class="mw-fade-in"><AiSettings /></div>
      </Match>
      <Match when={section() === "application"}>
        <div class="mw-fade-in"><ApplicationSettings /></div>
      </Match>
      <Match when={section() === "plugins"}>
        <div class="mw-fade-in"><PluginSettings /></div>
      </Match>
      <Match when={section() === "server"}>
        <div class="mw-fade-in"><ServicesSettings /></div>
      </Match>
      <Match when={section() === "about"}>
        <div class="mw-fade-in"><AboutSettings /></div>
      </Match>
    </Switch>
  );
}
