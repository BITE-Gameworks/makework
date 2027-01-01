/* @refresh reload */
import { createEffect, createMemo, createSignal, lazy, Match, on, onCleanup, onMount, Switch } from "solid-js";
import { account, restoreSession } from "./core/account";
import { isConversation, messagesHome, openWorkspace, restoreTabs, seedPopoutTab } from "./core/navigation";
import { letGoOf } from "./core/keptViews";
import { isEditorWindow, isPopout, onLetGo, placesInEditors, popoutPlace } from "./core/popout";
import { onlinePeers, refreshWorkspaceConnections, listServerless, openServerless, startWorkspace } from "./core/serverless";
import { followMessages, serveViewWindows, startMessages, stopMessages } from "./dm/messages";
import { startUpdateChecks } from "./core/updates";
import { setBootStatus } from "./core/ui";
import { startIdleTracker } from "./core/idle";
import { registerBuiltInPlugins } from "./plugins/builtin";
import { loadInstalledPlugins } from "./plugins/registry";
import { keepBuiltInsCurrent } from "./plugins/workspace";
import PerfMeter from "./dev/PerfMeter";
import Auth from "./shell/Auth";
import { watchBackButton } from "./shell/backButton";
import OpenLinkPrompt from "./shell/OpenLinkPrompt";
import { linksReady } from "./core/openLinks";
import PopoutShell from "./shell/PopoutShell";
import Shell from "./shell/Shell";

const EditorShell = lazy(() => import("./shell/EditorShell"));

void registerBuiltInPlugins();

let networkModeChanges = 0;

export default function App() {
  const [restoring, setRestoring] = createSignal(true);
  onMount(async () => {
    onCleanup(watchBackButton());
    if (!isEditorWindow) onCleanup(onLetGo(({ workspaceId, channelId }) => letGoOf(workspaceId, channelId)));
    startIdleTracker();
    try {
      await restoreSession();
    } catch (e) {
      console.warn("Saved session not restored:", e);
    }
    setRestoring(false);
  });
  // A memo, so profile edits (same id) don't start everything again; only signing in to an account does.
  const accountId = createMemo(() => account()?.id);
  createEffect(on(accountId, (id) => id && void start()));
  let activeAccount: string | null = null;
  let lastOfflineMode = false;
  createEffect(() => {
    const me = account();
    if (!me) return;
    if (activeAccount !== me.id) {
      activeAccount = me.id;
      lastOfflineMode = !!me.offlineMode;
      return;
    }
    const offline = !!me.offlineMode;
    if (offline === lastOfflineMode) return;
    lastOfflineMode = offline;
    void changeNetworkMode(offline);
  });

  return (
    <>
      <Switch>
        <Match when={account()}>{isEditorWindow ? <EditorShell /> : isPopout() ? <PopoutShell /> : <Shell />}</Match>
        <Match when={!restoring()}><Auth /></Match>
      </Switch>
      <OpenLinkPrompt />
      {import.meta.env.DEV && <PerfMeter />}
    </>
  );
}

async function start() {
  const networkModeAtStart = networkModeChanges;
  // Kept files must not be cleared when the disk fills up.
  void navigator.storage?.persist?.().catch(() => {});
  try {
    setBootStatus("Loading plugins...");
    await registerBuiltInPlugins();
    await loadInstalledPlugins();
    if (!isPopout()) startUpdateChecks();
    if (isEditorWindow) {
      followMessages(undefined);
      keepBuiltInsCurrent();
      setBootStatus("Opening the editor...");
      await (await import("./core/codeEditor")).startEditor();
      return;
    }
    if (isPopout()) {
      // A view window opens the one workspace it was given, or shows the one conversation, in that one tab. Nothing
      // account-wide (calls, notifications, private messages, bots) starts here: the main window owns all of that,
      // and a conversation shown here goes through it.
      const place = popoutPlace();
      followMessages(place && isConversation(place) ? place.peer : undefined);
      if (place) {
        if (place.workspaceId !== messagesHome) {
          setBootStatus("Opening the workspace...");
          if (!(await startWorkspace(place.workspaceId))) console.warn(`This computer hasn't joined ${place.workspaceId}.`);
        }
        seedPopoutTab(place);
      }
      return;
    }
    serveViewWindows();
    keepBuiltInsCurrent();
    void import("./core/ai/aiNode").then(({ keepHostedAiNode }) => keepHostedAiNode());
    void import("./core/ai/programs").then(({ servePrograms }) => servePrograms());
    void import("./agents/connector").then(({ watchConnectors }) => watchConnectors());
    setBootStatus("Opening workspaces...");
    const joined = await listServerless();
    const elsewhere = await placesInEditors();
    if (!restoreTabs(joined) && joined[0]) openWorkspace(joined[0]);
    for (const { workspaceId, channelId } of elsewhere) letGoOf(workspaceId, channelId);
    await openServerless();
    // Links opened from outside go on top of the restored tabs.
    linksReady();
    // Not waited for: it needs the account's workspace list from the user server.
    void import("./core/exploreAuto").then(({ ensureExplorePreset }) => ensureExplorePreset())
      .catch((e) => console.warn("Explore preset not created:", e));

    // A status change can race the first open: refresh the newly attached workspaces in the current mode.
    if (networkModeAtStart !== networkModeChanges) await refreshWorkspaceConnections();
    startMessages();

    if (joined.length > 0 && !account()?.offlineMode) {
      setBootStatus("Connecting to members...");
      await membersOnline(joined, 2500);
    }
  } finally {
    setBootStatus(null);
  }
}

async function changeNetworkMode(offline: boolean): Promise<void> {
  networkModeChanges++;
  if (isPopout()) {
    // A view window only follows its own workspace; private messages and everything account-wide stay in the main
    // window.
    await refreshWorkspaceConnections();
    return;
  }
  if (offline) stopMessages("Offline mode is on. Choose Online, Do not disturb or Hidden to reconnect.");
  await refreshWorkspaceConnections();
  if (!offline) startMessages();
}

// Resolves once any of the workspaces has a member online, or after `maxMs` (everyone may be offline).
function membersOnline(workspaceIds: string[], maxMs: number): Promise<void> {
  return new Promise((resolve) => {
    const started = Date.now();
    const check = () => {
      if (workspaceIds.some((id) => onlinePeers(id) > 0) || Date.now() - started >= maxMs) resolve();
      else setTimeout(check, 100);
    };
    check();
  });
}
