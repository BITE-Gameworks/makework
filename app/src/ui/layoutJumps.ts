// Slides children of a box from their old place when its layout jumps (a line wraps, a grid changes shape), so only a
// transform animates. Small moves, like those while a panel is being resized, are left as they are.
import { onCleanup } from "solid-js";
import { motionMs } from "./presence";

// A move to another line, or sideways by more than a resize moves things in one frame.
const rowJumpPx = 4;
const sideJumpPx = 16;

export function animateLayoutJumps(box: HTMLElement, items: () => Iterable<HTMLElement>): void {
  const last = new WeakMap<HTMLElement, { x: number; y: number }>();
  const place = (el: HTMLElement, origin: DOMRect) => {
    const r = el.getBoundingClientRect();
    return { x: r.left - origin.left, y: r.top - origin.top };
  };
  const observer = new ResizeObserver(() => {
    const origin = box.getBoundingClientRect();
    // Not laid out yet (just made, or hidden): its first real layout isn't a jump.
    if (!box.isConnected || origin.width === 0) return;
    for (const el of items()) {
      // Measured where the layout puts it, not where a running slide shows it.
      el.getAnimations().forEach((a) => a.id === "layout-jump" && a.cancel());
      const now = place(el, origin);
      const before = last.get(el);
      last.set(el, now);
      if (!before || motionMs() === 0) continue;
      const dx = before.x - now.x;
      const dy = before.y - now.y;
      if (Math.abs(dy) <= rowJumpPx && Math.abs(dx) <= sideJumpPx) continue;
      el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }],
        { id: "layout-jump", duration: motionMs() * 1.5, easing: "cubic-bezier(0.2, 0, 0, 1)" });
    }
  });
  observer.observe(box);
  onCleanup(() => observer.disconnect());
}
