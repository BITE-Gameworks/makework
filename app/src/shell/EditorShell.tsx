// The code editor's own window (core/codeEditor.ts): a folder's code with a docs channel beside it, and at the top which
// workspace the two belong to.
import { Match, Show, Switch, createSignal, type JSX } from "solid-js";
import { channelType } from "../core/channelTypes";
import { editorFailure, editorPlace, editorProject, inOwnWorkspace } from "../core/codeEditor";
import { desktop } from "../core/desktop";
import { openInMain } from "../core/popout";
import { readJson, writeJson } from "../core/storage";
import { bootStatus } from "../core/ui";
import { findChannel, workspaces } from "../core/workspaces";
import ChannelHost from "../plugins/ChannelHost";
import { Icon } from "../theme/icons";
import ModeSwitch from "../ui/ModeSwitch";
import ResizeHandle from "../ui/ResizeHandle";
import BareWindow from "./BareWindow";
import EditorConnection from "./EditorConnection";
import LoadingView from "./LoadingView";
import "./EditorShell.css";

type Shown = "code" | "both" | "docs";
const shownKey = "mw.editor.shown";
const widthKey = "mw.editor.docsWidth";
const [minWidth, usualWidth] = [280, 520];

export default function EditorShell() {
  const [shown, setShown] = createSignal<Shown>(readJson<Shown>(shownKey, "both"));
  const [width, setWidth] = createSignal(readJson<number>(widthKey, usualWidth));
  const [connecting, setConnecting] = createSignal(false);
  const show = (next: Shown) => {
    setShown(next);
    writeJson(shownKey, next);
  };
  const resize = (next: number | null) => setWidth(next === null ? usualWidth : Math.max(minWidth, next));
  const connection = () => {
    const place = editorPlace();
    return place && !inOwnWorkspace() ? workspaces.byId[place.workspaceId]?.info.name || "a workspace" : null;
  };
  const openMain = () => {
    const place = editorPlace();
    if (place && connection()) openInMain({ workspaceId: place.workspaceId, channelId: place.docs ?? place.code });
    else void desktop!.code!.editor.openMain();
  };

  const bar = (
    <header class="tab-bar editor-bar" data-drag-region /* lint-allow: the window's own bar */>
      <span class="editor-title" title={editorProject()?.shown}><Icon name="channel-code" size={16} />{editorProject()?.name ?? "Files"}</span>
      <ModeSwitch value={shown()} label="What this window shows" onChange={show} options={[
        { value: "code", label: channelType("code").label, icon: "channel-code" },
        { value: "both", label: "Both", icon: "docs-split" },
        { value: "docs", label: channelType("docs").label, icon: "channel-docs" },
      ]} />
      <button class="mw-button editor-connection" classList={{ connected: !!connection() }} disabled={!editorPlace()} onClick={() => setConnecting(true)}
        title={connection() ? "The workspace this window's channels are in" : "This window has a workspace of its own that only this computer has"}>
        <Icon name="link" size={16} />{connection() ? `Connected to ${connection()}` : "Connect to a workspace"}
      </button>
      <button class="mw-button" title="Open the whole app" onClick={openMain}><Icon name="open-external" size={16} />Open MakeWork</button>
      <span class="tab-bar-fill" data-drag-region /* lint-allow: the window's own bar */ />
    </header>
  );

  return (
    <BareWindow bar={bar}>
      <main class="main-view editor-panes">
        <Switch>
          <Match when={editorFailure()}>
            <div class="empty-state mw-fade-in"><h2>The editor didn't open</h2><p>{editorFailure()}</p></div>
          </Match>
          <Match when={bootStatus() ?? (editorPlace() ? null : "Opening the folder...")}>{(status) => <LoadingView status={status()} kind="document" />}</Match>
          <Match when={editorPlace()} keyed>{(place) => (
            <>
              <div class="editor-pane" classList={{ away: shown() === "docs" }}>
                <Pane workspaceId={place.workspaceId} channelId={place.code} active={shown() !== "docs"} onConnect={() => setConnecting(true)} />
              </div>
              <div class="editor-pane docs" classList={{ away: shown() === "code" }} style={shown() === "both" ? { width: `${width()}px` } : undefined}>
                <Show when={shown() === "both"}>
                  <ResizeHandle edge="left" label="Resize the pages" setWidth={resize} save={() => writeJson(widthKey, width())} />
                </Show>
                <Pane workspaceId={place.workspaceId} channelId={place.docs} active={shown() !== "code"} onConnect={() => setConnecting(true)} />
              </div>
            </>
          )}</Match>
        </Switch>
      </main>
      <EditorConnection open={connecting()} onClose={() => setConnecting(false)} />
    </BareWindow>
  );
}

function Pane(props: { workspaceId: string; channelId: number | null; active: boolean; onConnect: () => void }): JSX.Element {
  const missing = () => (
    <Show when={workspaces.byId[props.workspaceId]?.status !== "loading"} fallback={<LoadingView status="Opening the workspace..." kind="document" />}>
      <div class="empty-state mw-fade-in">
        <h2>{props.channelId === null ? `No ${channelType("docs").label} channel yet` : "This channel is gone"}</h2>
        <p>{props.channelId === null ? "Pick one of the workspace, or add one for this project." : "It was deleted, or you can't see it any more."}</p>
        <button class="mw-button mw-box" onClick={() => props.onConnect()}>Choose a channel</button>
      </div>
    </Show>
  );
  return (
    <Show when={findChannel(props.workspaceId, props.channelId)} fallback={missing()} keyed>
      {(channel) => <ChannelHost workspaceId={props.workspaceId} channel={channel} active={props.active} fallback={missing()} />}
    </Show>
  );
}
