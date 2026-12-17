// What a built-in plugin's package (vite.packages.ts) needs to run in an app that only installed it. The package
// draws with its own copy of Solid, so the app's signals don't update it: the undo history is followed here instead.
// Its styles come inline: an installed plugin's module brings no stylesheet of its own.
import { createRoot, createSignal } from "solid-js";
import type { History } from "./types";

// Adds the package's styles to the page once.
// A style kept by id; a newer version of the same id (an updated package) replaces the older one.
export function addStyle(id: string, css: string) {
  const existing = document.getElementById(id);
  if (existing) {
    if (existing.textContent !== css) existing.textContent = css;
    return;
  }
  const style = document.createElement("style");
  style.id = id;
  style.textContent = css;
  document.head.append(style);
}

// The app's history, read again after anything that can change it: what this view does, and keys pressed in it
// (the app's own undo shortcut).
export function followedHistory(history: History, element: HTMLElement): { history: History; dispose: () => void } {
  return createRoot((dispose) => {
    const [version, setVersion] = createSignal(0);
    const changed = () => setVersion((n) => n + 1);
    const read = <T,>(get: () => T) => () => (version(), get());
    const run = (action: Promise<void>) => {
      changed();
      return action.finally(changed);
    };
    element.addEventListener("keyup", changed);
    return {
      history: {
        entries: read(() => history.entries()),
        position: read(() => history.position()),
        busy: read(() => history.busy()),
        canUndo: read(() => history.canUndo()),
        canRedo: read(() => history.canRedo()),
        push: (entry) => { history.push(entry); changed(); },
        undo: () => run(history.undo()),
        redo: () => run(history.redo()),
        goTo: (position) => run(history.goTo(position)),
      },
      dispose: () => {
        element.removeEventListener("keyup", changed);
        dispose();
      },
    };
  });
}

