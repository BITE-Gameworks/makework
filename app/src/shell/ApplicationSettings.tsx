import { For, Show, createResource, createSignal } from "solid-js";
import { Checkbox } from "../ui/Checkbox";
import { desktop, desktopError, type BackgroundSettings, type DisplayServerChoice, type GpuChoice } from "../core/desktop";
import { powerSavingChoice, setPowerSavingChoice, type PowerSavingChoice } from "../core/power";
import { ghostThresholdMb, setGhostThresholdMb } from "../core/ui";
import { aiEnabled, aiKinds, aiOn, setAiEnabled, setAiKindOn } from "../core/ai";
import Collapse from "../ui/Collapse";
import { lightMode, setLightMode } from "../core/lightMode";
import { lowMemory, setLowMemory } from "../core/lowMemory";
import Select from "../ui/Select";
import { RestartToApply } from "./RestartToApply";

// Settings > Application: downloads, power saving, memory and graphics, AI features, and on desktop what closing the
// window does and starting with the computer.
export default function ApplicationSettings() {
  const saved = desktop ? createDesktopSettings() : null;
  return (
    <div class="settings-section">
      <h2>Application</h2>
      <h3>Files</h3>
      <label class="settings-field">
        <span>Download automatically up to</span>
        <input class="mw-input mw-box" type="number" min="0" step="1" value={ghostThresholdMb()}
          onChange={(e) => setGhostThresholdMb(Number(e.currentTarget.value) || 0)} />
        <span>MB</span>
      </label>
      <p class="hint">
        Chat images, and files in channels and folders you sync, are downloaded up to this size. Everything else
        stays on other members' devices, shown with its name, size and a preview, until you open it or sync that
        file. Synced files are kept on this device and updated when they change.
      </p>
      <h3>Power saving</h3>
      <div class="settings-field">
        <span>Save power</span>
        <Select<PowerSavingChoice> label="Power saving" value={powerSavingChoice()} onChange={setPowerSavingChoice}
          options={[
            { value: "auto", label: "On battery" },
            { value: "on", label: "Always" },
            { value: "off", label: "Never" },
          ]} />
      </div>
      <p class="hint">
        Leaves out effects that redraw the window all the time: the fading edges of scrolling areas, animated typing
        and loading dots, blinking bots and the Nodes globe turning by itself; spinners tick instead of turning.
        Scrolling stays smoother on a laptop and the battery lasts longer. Set for this device only.
      </p>
      <h3>Lightweight mode</h3>
      <Checkbox class="settings-check" checked={lightMode()} onChange={setLightMode} label="Only chat, voice, messages and tasks" />
      <p class="hint">
        Leaves every other kind of channel out of this device's channel lists and doesn't load the code for them, so the app
        starts faster and uses less memory. Their data still syncs, and they are back when you turn this off. On by default
        on phones. Changing it reloads the app. Set for this device only.
      </p>
      <h3>Memory and graphics</h3>
      <Checkbox class="settings-check" checked={lowMemory()} onChange={(on) => setLowMemory(on)} label="Use less memory" />
      <p class="hint">
        Closes workspaces 15 minutes after you last looked at them, and opens them one at a time to check for new
        messages, which light up as usual (mentions notify then): about every 15 minutes the ones you open most days,
        and down to every 2.5 hours the ones you rarely open. You can set this for each workspace in its settings,
        under For you. Opening one takes a moment longer, and while a workspace is closed its members see you as
        offline. Workspaces with your call, bots this device runs or an AI Node you share stay open. Set for this device only.
      </p>
      <Show when={saved}>{(d) => <GraphicsSettings desktop={d()} />}</Show>
      <h3>AI</h3>
      <Checkbox class="settings-check" checked={aiEnabled()} onChange={(on) => setAiEnabled(on)} label="Use AI features (large language models, Stable Diffusion and the like)" />
      <p class="hint">
        Shows the AI settings here and in workspaces, and lets plugins and bots on this device use models. When off,
        nothing on this device sends anything to a model. Set for this device only.
      </p>
      <Collapse open={aiEnabled()}>
        <div class="settings-sub">
          <For each={aiKinds}>
            {(kind) => (
              <>
                <Checkbox class="settings-check" checked={aiOn(kind.id)} onChange={(on) => setAiKindOn(kind.id, on)} label={`${kind.label}`} />
                <p class="hint">{kind.hint}</p>
              </>
            )}
          </For>
        </div>
      </Collapse>
      <Show when={saved}>{(d) => <DesktopSettings desktop={d()} />}</Show>
    </div>
  );
}

type DesktopState = ReturnType<typeof createDesktopSettings>;

function createDesktopSettings() {
  const [settings, { mutate, refetch }] = createResource(() => desktop?.background?.get());
  const [saveError, setSaveError] = createSignal("");
  const change = async (changes: Partial<BackgroundSettings>) => {
    try {
      mutate(await desktop!.background!.set(changes));
      setSaveError("");
    } catch (e) {
      setSaveError(desktopError(e).message);
      void refetch();
    }
  };
  return { settings, saveError, change };
}

function GraphicsSettings(props: { desktop: DesktopState }) {
  const { settings, change } = props.desktop;
  return (
    <Show when={settings()}>
      {(s) => (
        <>
          <Show when={s().gpu}>
            <div class="settings-field">
              <span>Graphics card</span>
              <Select<GpuChoice> label="Graphics card" value={s().gpu!} onChange={(gpu) => void change({ gpu })}
                options={[
                  { value: "auto", label: "Automatic" },
                  { value: "integrated", label: "Integrated (saves power)" },
                  { value: "discrete", label: "High performance" },
                ]} />
            </div>
            <p class="hint">
              For computers with two graphics cards. Automatic draws on the integrated one on a laptop, which uses less
              power, and leaves the choice to the system elsewhere. Choose High performance when the window is on a
              monitor plugged into the other card.
            </p>
            <RestartToApply when={s().gpuRestart} />
          </Show>
          <Show when={s().displayServerAvailable}>
            <div class="settings-field">
              <span>Display server</span>
              <Select<DisplayServerChoice> label="Display server" value={s().displayServer ?? "auto"}
                onChange={(displayServer) => void change({ displayServer })}
                options={[
                  { value: "auto", label: "Automatic" },
                  { value: "wayland", label: "Wayland" },
                  { value: "x11", label: "XWayland" },
                ]} />
            </div>
            <p class="hint">
              Wayland is sharper on scaled screens and scrolls smoother. XWayland can work better with some drivers,
              screen sharing and window managers. Automatic uses Wayland and switches to XWayland only when another
              setting needs it (leaving graphics memory to AI, blur behind glass themes).
            </p>
            <RestartToApply when={s().displayServerRestart} />
          </Show>
        </>
      )}
    </Show>
  );
}

function DesktopSettings(props: { desktop: DesktopState }) {
  const { settings, saveError, change } = props.desktop;
  return (
    <>
      <h3>Desktop</h3>
      <Show when={saveError()}>
        <p class="auth-error" role="alert">{saveError()}</p>
      </Show>
      <Show when={settings()} fallback={<Show when={!settings.loading}><p class="hint">Restart the app to finish updating it.</p></Show>}>
        {(s) => (
          <>
            <Checkbox class="settings-check" checked={s().closeToTray} onChange={(on) => void change({ closeToTray: on })} label="Keep running in the tray when the window is closed" />
            <p class="hint">
              Calls, messages and downloads go on while the window is hidden. Quit from the tray icon's menu. When off,
              closing the window quits MakeWork.
            </p>
            <Checkbox class="settings-check" checked={s().launchAtStartup} disabled={!s().startupAvailable} onChange={(on) => void change({ launchAtStartup: on })} label="Start MakeWork when the computer starts" />
            <p class="hint">
              <Show when={s().startupAvailable} fallback="Only in the installed app.">
                It starts in the tray when closing to the tray is on, else with its window open.
              </Show>
            </p>
          </>
        )}
      </Show>
    </>
  );
}
