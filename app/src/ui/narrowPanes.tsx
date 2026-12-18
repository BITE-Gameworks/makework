import { Show, createSignal } from "solid-js";
import { readJson, writeJson } from "../core/storage";
import { narrow } from "../core/ui";
import { Icon } from "../theme/icons";
import { flip, snapshot, type Snapshot } from "./flip";
import { motionMs } from "./presence";

// A view's side panes (layer lists, page trees, properties). On narrow screens they don't fit beside its content: they
// open over it, one at a time, from buttons in the view's header (views.css `.narrow-pane`). Wide, a right pane's
// button collapses it, remembered on this device under the view's name. A wide pane slides in and out; `content` (the
// view's list of cards) is then laid out once for its final width and its items move there smoothly.
export function createPanes<T extends string>(view = "", options: { content?: () => HTMLElement | undefined } = {}) {
  const [open, setOpen] = createSignal<T | null>(null);
  const key = `mw.collapsedPanes.${view}`;
  const [collapsed, setCollapsed] = createSignal<T[]>(view ? readJson<T[]>(key, []) : []);
  const isCollapsed = (pane: T) => !narrow() && collapsed().includes(pane);
  const elements = new Map<T, HTMLElement>();
  const sliding = new Set<T>();
  // Panes that appear while the view is already showing slide in; those there from the start don't.
  const shownAt = performance.now();
  const store = (pane: T, on: boolean) => {
    setCollapsed((list) => (on ? [...list, pane] : list.filter((p) => p !== pane)));
    if (view) writeJson(key, collapsed());
  };
  // The pane's width slides to or from nothing; its content keeps its width meanwhile and is cut off, not reflowed.
  const easing = "cubic-bezier(0.2, 0, 0, 1)";
  const duration = () => motionMs() * 1.5;
  // Lays the content out at the width it ends with (null: as it is now) and moves its items there from `before`;
  // the returned function lets the content follow the view again.
  const settle = (before: Snapshot | null, width: number | null) => {
    const box = options.content?.();
    if (!box || !before) return () => {};
    const outer = box.parentElement;
    box.style.width = `${width ?? box.getBoundingClientRect().width}px`;
    box.style.maxWidth = "none";
    box.style.flex = "none";
    if (outer) outer.style.overflowX = "hidden";
    flip(before, { duration: duration(), easing });
    return () => {
      box.style.width = box.style.maxWidth = box.style.flex = "";
      if (outer) outer.style.overflowX = "";
    };
  };
  const contentSnapshot = () => {
    const box = options.content?.();
    return box ? snapshot(box) : null;
  };
  const slide = (el: HTMLElement, from: number, to: number, width: number) => {
    // Not the ones laid over the pane, such as a resize handle: they don't reflow, and would fill it.
    const kids = ([...el.children] as HTMLElement[]).filter((kid) => getComputedStyle(kid).position !== "absolute");
    for (const kid of kids) kid.style.minWidth = `${width}px`;
    el.style.overflow = "hidden";
    const done = () => {
      for (const kid of kids) kid.style.minWidth = "";
      el.style.overflow = "";
    };
    return el.animate([{ width: `${from}px`, opacity: from ? 1 : 0 }, { width: `${to}px`, opacity: to ? 1 : 0 }],
      { duration: duration(), easing }).finished.then(done, done);
  };
  const expand = (pane: T) => {
    const before = contentSnapshot();
    store(pane, false);
    const el = elements.get(pane);
    if (!el || !el.isConnected || motionMs() === 0) return;
    const width = el.getBoundingClientRect().width;
    const release = settle(before, null);
    sliding.add(pane);
    void slide(el, 0, width, width).then(() => { sliding.delete(pane); release(); });
  };
  return {
    open,
    toggle: (pane: T) => setOpen(() => (open() === pane ? null : pane)),
    close: () => setOpen(null),
    isCollapsed,
    // On the pane's container, so collapsing can animate it.
    ref: (pane: T) => (el: HTMLElement) => {
      elements.set(pane, el);
      if (narrow() || isCollapsed(pane) || motionMs() === 0 || performance.now() - shownAt < 500) return;
      // Still outside the page here: the content shows its layout from before the pane.
      const before = contentSnapshot();
      queueMicrotask(() => {
        if (!el.isConnected || sliding.has(pane)) return;
        const width = el.getBoundingClientRect().width;
        if (!width) return;
        const release = settle(before, null);
        sliding.add(pane);
        void slide(el, 0, width, width).then(() => { sliding.delete(pane); release(); });
      });
    },
    // Shows the pane: over the view while narrow, else expanded when it was collapsed.
    reveal: (pane: T) => {
      if (narrow()) setOpen(() => pane);
      else if (isCollapsed(pane) && !sliding.has(pane)) expand(pane);
    },
    toggleCollapsed: (pane: T) => {
      if (sliding.has(pane)) return;
      const closing = !collapsed().includes(pane);
      const el = elements.get(pane);
      if (!el || !el.isConnected || narrow() || motionMs() === 0) return store(pane, closing);
      if (closing) {
        const width = el.getBoundingClientRect().width;
        const box = options.content?.();
        const release = settle(contentSnapshot(), box ? box.getBoundingClientRect().width + width : null);
        sliding.add(pane);
        void slide(el, width, 0, width).then(() => { sliding.delete(pane); store(pane, true); release(); });
      } else {
        expand(pane);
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
