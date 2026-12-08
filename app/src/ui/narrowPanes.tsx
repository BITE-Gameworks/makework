import { Show, createSignal } from "solid-js";
import { readJson, writeJson } from "../core/storage";
import { narrow } from "../core/ui";
import { Icon } from "../theme/icons";
import { motionMs } from "./presence";

// A view's side panes (layer lists, page trees, properties). On narrow screens they don't fit beside its content: they
// open over it, one at a time, from buttons in the view's header (views.css `.narrow-pane`). Wide, a right pane's
// button collapses it, remembered on this device under the view's name.
export function createPanes<T extends string>(view = "") {
  const [open, setOpen] = createSignal<T | null>(null);
  const key = `mw.collapsedPanes.${view}`;
  const [collapsed, setCollapsed] = createSignal<T[]>(view ? readJson<T[]>(key, []) : []);
  const isCollapsed = (pane: T) => !narrow() && collapsed().includes(pane);
  const elements = new Map<T, HTMLElement>();
  const sliding = new Set<T>();
  const store = (pane: T, on: boolean) => {
    setCollapsed((list) => (on ? [...list, pane] : list.filter((p) => p !== pane)));
    if (view) writeJson(key, collapsed());
  };
  // The pane's width slides to or from nothing; its content keeps its width meanwhile and is cut off, not reflowed.
  const slide = (el: HTMLElement, from: number, to: number, width: number) => {
    const kids = [...el.children] as HTMLElement[];
    for (const kid of kids) kid.style.minWidth = `${width}px`;
    el.style.overflow = "hidden";
    const done = () => {
      for (const kid of kids) kid.style.minWidth = "";
      el.style.overflow = "";
    };
    return el.animate([{ width: `${from}px`, opacity: from ? 1 : 0 }, { width: `${to}px`, opacity: to ? 1 : 0 }],
      { duration: motionMs() * 1.5, easing: "cubic-bezier(0.2, 0, 0, 1)" }).finished.then(done, done);
  };
  return {
    open,
    toggle: (pane: T) => setOpen(() => (open() === pane ? null : pane)),
    close: () => setOpen(null),
    isCollapsed,
    // On the pane's container, so collapsing can animate it.
    ref: (pane: T) => (el: HTMLElement) => elements.set(pane, el),
    toggleCollapsed: (pane: T) => {
      if (sliding.has(pane)) return;
      const closing = !collapsed().includes(pane);
      const el = elements.get(pane);
      if (!el || !el.isConnected || narrow() || motionMs() === 0) return store(pane, closing);
      if (closing) {
        const width = el.getBoundingClientRect().width;
        sliding.add(pane);
        void slide(el, width, 0, width).then(() => { sliding.delete(pane); store(pane, true); });
      } else {
        store(pane, false);
        const width = el.getBoundingClientRect().width;
        sliding.add(pane);
        void slide(el, 0, width, width).then(() => sliding.delete(pane));
      }
    },
    // Classes for the pane's container.
    classes: (pane: T, side: "left" | "right") => ({
      "narrow-pane": narrow(), [`narrow-pane-${side}`]: narrow(), open: narrow() && open() === pane, "pane-collapsed": isCollapsed(pane),
    }),
  };
}

export type Panes<T extends string> = ReturnType<typeof createPanes<T>>;

// The header button for one pane: while narrow it opens the pane over the view; wide, a right pane's button shows or
// collapses it.
export function PaneButton<T extends string>(props: { panes: Panes<T>; pane: T; icon: string; label: string; side?: "left" | "right" }) {
  const wide = () => !narrow() && props.side === "right";
  const on = () => (wide() ? !props.panes.isCollapsed(props.pane) : props.panes.open() === props.pane);
  return (
    <Show when={narrow() || props.side === "right"}>
      <button class="icon-button" classList={{ on: on() }} title={wide() ? `${on() ? "Hide" : "Show"} ${props.label.toLowerCase()}` : props.label}
        aria-label={props.label} aria-expanded={on()}
        onClick={() => (wide() ? props.panes.toggleCollapsed(props.pane) : props.panes.toggle(props.pane))}>
        <Icon name={wide() ? (on() ? "panel-close" : "panel-open") : props.icon} />
      </button>
    </Show>
  );
}
