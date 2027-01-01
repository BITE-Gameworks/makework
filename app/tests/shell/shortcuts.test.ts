import { expect, it, vi } from "vitest";

vi.mock("../../src/core/desktop", () => ({ desktop: {} }));
vi.mock("../../src/core/quickSwitcher", () => ({ toggleQuickSwitcher: () => {} }));
vi.mock("../../src/core/workspaces", () => ({ workspaces: { order: [] } }));
vi.mock("../../src/core/navigation", () => ({
  activeTabId: () => "1", tabs: () => Array.from({ length: 9 }, (_, i) => ({ id: String(i + 1) })), current: () => null,
  closeTabs: () => {}, goBack: () => {}, goForward: () => {}, openInNewTab: () => {}, reopenClosedTab: () => {}, selectTab: () => {},
}));
vi.mock("../../src/shell/channelOrder", () => ({ stepChannel: () => {}, stepUnread: () => {} }));
const { onShortcut, shortcutPresses } = await import("../../src/shell/shortcuts");
const { pressOf } = await import("../../electron/sharedBrowser.js");
vi.mock("electron", () => ({ app: {}, ipcMain: { handle() {}, on() {} }, session: {}, webContents: {}, net: {}, protocol: {} }));
vi.mock("../../electron/adblock.js", () => ({ answerFrames: () => {}, startAdblock: async () => {}, checkRequest: () => {} }));

it("lists every key the app takes, for those pressed in a web page", () => {
  const keys = [..."abcdefghijklmnopqrstuvwxyz0123456789", "Tab", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Escape", "Enter", "F5"];
  const taken = new Set<string>();
  for (const key of keys) for (let held = 0; held < 8; held++) {
    const [control, alt, shift] = [(held & 1) > 0, (held & 2) > 0, (held & 4) > 0];
    const event = { key, ctrlKey: control, metaKey: false, altKey: alt, shiftKey: shift, defaultPrevented: false, preventDefault() { taken.add(pressOf({ control, meta: false, alt, shift, key })); } };
    onShortcut(event as unknown as KeyboardEvent);
  }
  // With Shift these go back and forward too in the app; a page keeps them, as they select text there.
  for (const press of ["alt+shift+arrowleft", "alt+shift+arrowright"]) taken.delete(press);
  expect([...taken].sort()).toEqual([...shortcutPresses].sort());
});
