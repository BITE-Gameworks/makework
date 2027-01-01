import { Show, createEffect, on, onCleanup, onMount } from "solid-js";
import { watchTextMenu } from "../ui/textSelection";
import { current } from "../core/navigation";
import { drawerOpen, narrow, overlay, setDrawerOpen, sidePanel } from "../core/ui";
import ChannelBar from "./ChannelBar";
import MainView from "./MainView";
import WorkspaceBar from "./WorkspaceBar";
import SidePanel from "./SidePanel";
import TabBar from "./TabBar";
import ContextMenu from "../ui/ContextMenuHost";
import { dialogOpen } from "../ui/Dialog";
import { watchLongPress } from "../ui/longPress";
import { createPresence } from "../ui/presence";
import ViewerOverlay from "./ViewerOverlay";
import WindowControls, { hasWindowControls } from "./WindowControls";
import VoicePanel from "../voice/VoicePanel";
import Overlays from "./Overlays";
import { fetchLaterPages } from "./laterPages";
import ResetPrompt from "./ResetPrompt";
import FeedbackDialog from "./FeedbackDialog";
import Notices from "./Notices";
import QuickSwitcher from "./QuickSwitcher";
import { takePageKeys } from "./pageKeys";
import { onShortcut, shortcutPresses } from "./shortcuts";
import { opensDrawer, swipePx } from "./drawerSwipe";
import { watchResets } from "../core/resets";
import { watchProfile } from "../core/account";
import { watchOwnProfile } from "../core/members";
import { watchSyncedPrefs } from "../core/syncedPrefs";
import { inputMode, pttKey } from "../voice/micSettings";
import { isPushToTalk } from "../voice/pushToTalk";
import { call } from "../voice/state";
import "./shell.css";
import ShareDialog from "./ShareDialog";

export default function Shell() {
  // Narrow: the drawer starts open while nothing is open, and closes once a channel or conversation is picked
  // (switching workspaces keeps it open on the new channel list), or a page, panel or dialog opens over the view. A
  // dialog would open behind it: the drawer is drawn over dialogs, which stay under popovers.
  let where = current();
  createEffect(on(current, (now) => {
    const before = where;
    where = now;
    if (!narrow()) return;
    if (!now) return void setDrawerOpen(true);
    if (before && before.workspaceId !== now.workspaceId) return;
    setDrawerOpen(false);
  }));
  createEffect(on([overlay, sidePanel, dialogOpen], ([o, p, d]) => (o || p || d) && setDrawerOpen(false), { defer: true }));
  createEffect(on(narrow, (n) => setDrawerOpen(n && !current()?.channelId && !current()?.peer && !current()?.page)));
  const backdrop = createPresence(() => narrow() && drawerOpen());

  // A swipe to the right opens the drawer (drawerSwipe.ts says where one may start); one to the left on the open
  // drawer closes it. A long press that opened a menu or started a selection keeps the rest of its touch.
  let swipe: { x: number; y: number; opening: boolean } | null = null;
  const onTouchStart = (e: TouchEvent) => {
    const t = e.touches[0];
    if (!narrow() || e.touches.length !== 1) return;
    if (!drawerOpen() && !opensDrawer(e.target, t.clientX)) return;
    swipe = { x: t.clientX, y: t.clientY, opening: !drawerOpen() };
  };
  const onTouchEnd = (e: TouchEvent) => {
    const t = e.changedTouches[0];
    // A touch the page took for itself (a finger dragging a card, ui/touchDrag.ts) isn't a swipe.
    if (e.defaultPrevented) swipe = null;
    if (!swipe || !t) return;
    const dx = t.clientX - swipe.x;
    const sideways = Math.abs(dx) > Math.abs(t.clientY - swipe.y) * 1.5;
    if (sideways && swipe.opening && dx > swipePx) setDrawerOpen(true);
    if (sideways && !swipe.opening && dx < -swipePx) setDrawerOpen(false);
    swipe = null;
  };
  // Captured: menus stop the event on its way up.
  const onContextMenu = () => (swipe = null);

  onMount(() => onCleanup(fetchLaterPages()));
  onMount(() => {
    const updatePixelSize = () => document.documentElement.style.setProperty("--mw-device-pixel", `${1 / window.devicePixelRatio}px`);
    updatePixelSize();
    window.addEventListener("resize", updatePixelSize);
    onCleanup(() => window.removeEventListener("resize", updatePixelSize));
    document.addEventListener("keydown", onShortcut);
    onCleanup(takePageKeys(shortcutPresses, () => (call() && isPushToTalk(inputMode()) ? pttKey() : null)));
    document.addEventListener("contextmenu", onContextMenu, true);
    onCleanup(() => document.removeEventListener("contextmenu", onContextMenu, true));
    onCleanup(watchResets());
    watchProfile();
    watchOwnProfile();
    watchSyncedPrefs();
    onCleanup(watchLongPress());
    onCleanup(watchTextMenu());
  });
  onCleanup(() => document.removeEventListener("keydown", onShortcut));

  return (
    <div class="shell" classList={{ "has-window-controls": hasWindowControls, narrow: narrow(), "drawer-open": narrow() && drawerOpen() }}
      onTouchStart={onTouchStart} onTouchEnd={onTouchEnd} onTouchCancel={() => (swipe = null)}>
      <div class="sidebars" inert={narrow() && !drawerOpen()}>
        <div class="sidebars-top">
          <WorkspaceBar />
          <ChannelBar />
        </div>
        <VoicePanel />
      </div>
      <div class="workspace">
        <TabBar />
        <div class="workspace-body">
          <MainView />
          <SidePanel />
          <Overlays />
          <ViewerOverlay />
        </div>
      </div>
      <Show when={backdrop.mounted()}>
        <div class="drawer-backdrop" classList={{ visible: backdrop.visible() }} aria-hidden="true" onClick={() => setDrawerOpen(false)} />
      </Show>
      <ContextMenu />
      <ResetPrompt />
      <Notices />
      <FeedbackDialog />
      <QuickSwitcher />
      <ShareDialog />
      <WindowControls />
    </div>
  );
}
