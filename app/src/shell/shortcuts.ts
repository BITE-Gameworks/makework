// The app's keyboard shortcuts. A field or view that used a key itself (the editor's Ctrl+K link) has prevented its
// default by the time this runs. Browsers keep Ctrl+T, W and Tab for themselves, so those are desktop only.
import { desktop } from "../core/desktop";
import { activeTabId, closeTabs, current, goBack, goForward, openInNewTab, reopenClosedTab, selectTab, tabs } from "../core/navigation";
import { toggleQuickSwitcher } from "../core/quickSwitcher";
import { workspaces } from "../core/workspaces";
import { stepChannel, stepUnread } from "./channelOrder";

export const newBlankTab = () => {
  const here = current();
  openInNewTab({ workspaceId: here?.workspaceId ?? workspaces.order[0] ?? "", channelId: null });
};

const closeActiveTab = () => closeTabs([activeTabId()]);

function stepTab(by: number) {
  const list = tabs();
  if (list.length < 2) return;
  const at = list.findIndex((t) => t.id === activeTabId());
  selectTab(list[(at + by + list.length) % list.length].id);
}

// The keys below as main writes them (electron/sharedBrowser.js), for those pressed in a web page (pageKeys.ts).
export const shortcutPresses = [
  "alt+arrowleft", "alt+arrowright", "alt+arrowup", "alt+arrowdown", "alt+shift+arrowup", "alt+shift+arrowdown", "mod+k", "mod+p", ...Array.from({ length: 9 }, (_, i) => `mod+${i + 1}`),
  "mod+tab", "mod+shift+tab", "mod+t", "mod+shift+t", "mod+w",
];

export function onShortcut(e: KeyboardEvent): void {
  if (e.defaultPrevented) return;
  const run = shortcutFor(e);
  if (!run) return;
  e.preventDefault();
  run();
}

// Whether a press is the app's: those in a web page from an AI Node (plugins/streamedPages.tsx) are the page's otherwise.
export const isShortcut = (e: KeyboardEvent): boolean => shortcutFor(e) !== null;

function shortcutFor(e: KeyboardEvent): (() => void) | null {
  if (e.altKey && !e.ctrlKey && !e.metaKey) {
    if (e.key === "ArrowLeft") return goBack;
    if (e.key === "ArrowRight") return goForward;
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      const by = e.key === "ArrowDown" ? 1 : -1;
      return () => (e.shiftKey ? stepUnread(by) : stepChannel(by));
    }
    return null;
  }
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return null;
  const key = e.key.toLowerCase();
  if (!e.shiftKey && (key === "k" || key === "p")) return toggleQuickSwitcher;
  if (e.key >= "1" && e.key <= "9" && !e.shiftKey) {
    const list = tabs();
    const tab = e.key === "9" ? list.at(-1) : list[Number(e.key) - 1];
    return tab ? () => selectTab(tab.id) : null;
  }
  if (!desktop) return null;
  if (key === "tab") return () => stepTab(e.shiftKey ? -1 : 1);
  if (key === "t") return e.shiftKey ? reopenClosedTab : newBlankTab;
  if (key === "w" && !e.shiftKey) return closeActiveTab;
  return null;
}
