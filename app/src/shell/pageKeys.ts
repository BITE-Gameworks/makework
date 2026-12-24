// The app's own keys pressed in a web page shown in the app (plugins/desktopPages.ts), which takes the keyboard. Main keeps
// them from the page, and they are played here on the page's element, for its view and then for the shell.
import { createEffect, createRoot, onCleanup } from "solid-js";
import { desktop } from "../core/desktop";
import type { PttKey } from "../voice/pushToTalk";

// `talk`: the push-to-talk key while it does something (reactive).
export function takePageKeys(presses: string[], talk: () => PttKey | null = () => null): () => void {
  const pages = desktop?.privatePages;
  if (!pages) return () => {};
  return createRoot((stop) => {
    createEffect(() => {
      const key = talk();
      pages.setKeys(presses, key && { ...key });
    });
    onCleanup(pages.onKey(({ type, ...press }) =>
      void (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent(type, { ...press, bubbles: true, cancelable: true }))));
    return stop;
  });
}
