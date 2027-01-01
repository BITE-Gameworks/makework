import { onCleanup, onMount, type JSX } from "solid-js";
import { goBack, goForward } from "../core/navigation";
import { takePageKeys } from "./pageKeys";
import SidePanel from "./SidePanel";
import ContextMenu from "../ui/ContextMenuHost";
import ViewerOverlay from "./ViewerOverlay";
import WindowControls, { hasWindowControls } from "./WindowControls";
import Overlays from "./Overlays";
import ResetPrompt from "./ResetPrompt";
import Notices from "./Notices";
import { watchResets } from "../core/resets";
import { watchProfile } from "../core/account";
import { watchSyncedPrefs } from "../core/syncedPrefs";
import "./shell.css";
import ShareDialog from "./ShareDialog";

// What every window of the app but the main one is made of: a bar with room for the window's own buttons, what it shows, and
// the layers over it. No workspace or channel bars, no voice panel, no calls, no notifications of its own; the main window
// owns all of that. Links here that point at another workspace are handed to the main window (core/popout.ts).
export default function BareWindow(props: { bar: JSX.Element; children: JSX.Element }) {
  const onKey = (e: KeyboardEvent) => {
    if (!e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === "ArrowLeft") goBack();
    else if (e.key === "ArrowRight") goForward();
    else return;
    e.preventDefault();
  };
  onMount(() => {
    document.addEventListener("keydown", onKey);
    onCleanup(takePageKeys(["alt+arrowleft", "alt+arrowright"]));
    onCleanup(watchResets());
    watchProfile();
    watchSyncedPrefs();
  });
  onCleanup(() => document.removeEventListener("keydown", onKey));

  return (
    <div class="shell" classList={{ "has-window-controls": hasWindowControls }}>
      <div class="workspace">
        {props.bar}
        <div class="workspace-body">
          {props.children}
          <SidePanel />
          <Overlays />
          <ViewerOverlay />
        </div>
      </div>
      <ContextMenu />
      <ShareDialog />
      <ResetPrompt />
      <Notices />
      <WindowControls />
    </div>
  );
}
