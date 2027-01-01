// Shows the open overlay page (core/ui.ts overlay): the app's settings or a workspace's. Keeps the last one while it
// fades out.
import { Match, Show, Switch, createMemo, lazy } from "solid-js";
import { ownSources } from "../core/ai/settings";
import { workspaces } from "../core/workspaces";
import { appSettings, closeOverlays, overlay, showOverlay, type Overlay } from "../core/ui";
import { isServerless } from "../core/serverless";
import OverlayPage from "../ui/OverlayPage";
import { createPresence } from "../ui/presence";
import { loadingNote } from "./LoadingView";
import { fetchSettings, fetchWorkspaceSettings } from "./laterPages";
import { shownSettingsSections, shownWorkspaceSettingsSections } from "./settingsSections";

const AiNodeView = lazy(() => import("./AiNodeView"));
const SettingsContent = lazy(fetchSettings);
const WorkspaceSettingsContent = lazy(fetchWorkspaceSettings);

export default function Overlays() {
  const presence = createPresence(() => overlay() !== null);
  const shown = createMemo<Overlay | null>((previous) => overlay() ?? previous, null);
  const server = () => {
    const o = shown();
    return o?.kind === "workspace" ? o : null;
  };
  const aiNode = () => {
    const o = shown();
    return o?.kind === "aiNode" ? ownSources().find((s) => s.id === o.sourceId) ?? null : null;
  };
  const back = () => {
    const o = shown();
    return (o?.kind === "aiNode" && o.from) || appSettings("ai");
  };
  const section = () => {
    const o = shown();
    return o && o.kind !== "aiNode" ? o.section : "";
  };
  return (
    <Show when={presence.mounted()}>
      <Switch>
        <Match when={shown()?.kind === "app"}>
          <OverlayPage visible={presence.visible()} title="Settings" sections={shownSettingsSections()} section={section()}
            onSection={(next) => showOverlay({ kind: "app", section: next })} onClose={closeOverlays}>
            <SettingsContent section={section()} />
          </OverlayPage>
        </Match>
        <Match when={aiNode()}>
          {(source) => (
            <OverlayPage visible={presence.visible()} title={`AI Node: ${source().label || source().url}`} sections={[]} section=""
              onSection={() => {}} onClose={() => showOverlay(back())}>
              <AiNodeView source={source()} />
            </OverlayPage>
          )}
        </Match>
        <Match when={server()}>
          {(o) => (
            <OverlayPage visible={presence.visible()} title={`${workspaces.byId[o().workspaceId]?.info.name ?? "Workspace"} ${o().section === "profile" ? "members" : "settings"}`}
              sections={o().section === "profile" ? [] : shownWorkspaceSettingsSections().filter((s) => s.id !== "profile")} section={o().section}
              onSection={(section) => showOverlay({ kind: "workspace", workspaceId: o().workspaceId, section })} onClose={closeOverlays}>
              <Show when={isServerless(o().workspaceId)} fallback={<p class="hint">{loadingNote(false)}</p>}>
                <WorkspaceSettingsContent workspaceId={o().workspaceId} section={o().section} />
              </Show>
            </OverlayPage>
          )}
        </Match>
      </Switch>
    </Show>
  );
}
