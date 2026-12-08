// The entry of the plugin's .mwp (vite.packages.ts), for apps without it built in. The package draws with its own copy
// of Solid, so the app's signals don't update it: the undo history is followed here instead. Its styles come inline: an
// installed plugin's module brings no stylesheet of its own.
import { createRoot, createSignal } from "solid-js";
import type { ChannelContext, ClientPlugin, History } from "../../types";
import css from "./objects.css?inline";
import { objectsCore } from "./plugin";

const styleId = "makework-objects-style";

function addStyle() {
  if (document.getElementById(styleId)) return;
  const style = document.createElement("style");
  style.id = styleId;
  style.textContent = css;
  document.head.append(style);
}

// The app's history, read again after anything that can change it: what this view does, and keys pressed in it
// (the app's own undo shortcut).
function followedHistory(history: History, element: HTMLElement): { history: History; dispose: () => void } {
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

const objectsPackagePlugin: ClientPlugin = {
  ...objectsCore,
  channelViews: {
    objects(element, context: ChannelContext) {
      addStyle();
      const followed = followedHistory(context.history, element);
      const stop = objectsCore.channelViews!.objects(element, { ...context, history: followed.history });
      return () => {
        stop?.();
        followed.dispose();
      };
    },
  },
  exports: {
    objects: {
      ...objectsCore.exports!.objects,
      render(id, kind, context, element) {
        addStyle();
        return objectsCore.exports!.objects.render(id, kind, context, element);
      },
    },
  },
};

export default objectsPackagePlugin;
